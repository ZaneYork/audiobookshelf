"""Offline SenseVoice emissions + official CTC alignment for supplied text.

One encoder pass also preserves its independent native hypothesis. Forced text
without an actual greedy emission for every piece is not trusted as alignment.
"""
import argparse,contextlib,gc,hashlib,importlib.util,json,os,pathlib,resource,socket,sys,time,wave

def sha(p):
 h=hashlib.sha256()
 with p.open('rb') as f:
  for b in iter(lambda:f.read(1048576),b''):h.update(b)
 return h.hexdigest()

def main():
 p=argparse.ArgumentParser();p.add_argument('--models-root',type=pathlib.Path,required=True);p.add_argument('--threads',type=int,default=4);a=p.parse_args();assert 1<=a.threads<=8
 os.environ.update(HF_HUB_OFFLINE='1',TRANSFORMERS_OFFLINE='1',HF_HUB_DISABLE_TELEMETRY='1',HF_HUB_DISABLE_IMPLICIT_TOKEN='1',TORCH_FORCE_WEIGHTS_ONLY_LOAD='1')
 for name,sub in [('MODELSCOPE_CACHE','offline-modelscope-cache'),('HF_HOME','offline-hf-cache'),('TORCH_HOME','offline-torch-cache'),('NUMBA_CACHE_DIR','offline-numba-cache'),('XDG_CACHE_HOME','offline-toolkit-cache')]:os.environ[name]=str(a.models_root/sub)
 old=socket.socket.connect
 def blocked(sock,address):
  if sock.family in (socket.AF_INET,socket.AF_INET6):raise RuntimeError('CTC worker network forbidden')
  return old(sock,address)
 socket.socket.connect=blocked
 socket.socket.connect_ex=lambda *args:(_ for _ in ()).throw(RuntimeError('CTC worker network forbidden'))
 import torch
 torch.set_num_threads(a.threads);torch.set_num_interop_threads(1)
 with contextlib.redirect_stdout(sys.stderr):
  import funasr
  from funasr import AutoModel
  from funasr.models.sense_voice.utils.ctc_alignment import ctc_forced_align
 spec=importlib.util.spec_from_file_location('native_alignment',pathlib.Path(__file__).with_name('local-funasr-transcribe.py'));native_module=importlib.util.module_from_spec(spec);spec.loader.exec_module(native_module)
 directory=a.models_root/'FunAudioLLM-SenseVoiceSmall';manifest=json.loads((directory/'pinned-files.json').read_text())
 for row in manifest['files']:
  assert (directory/row['file']).stat().st_size==row['bytes'] and sha(directory/row['file'])==row['sha256']
 code=pathlib.Path(funasr.__file__).parent
 paths=['models/sense_voice/model.py','models/sense_voice/utils/ctc_alignment.py','models/ctc/ctc.py','auto/auto_model.py','utils/load_utils.py','tokenizer/sentencepiece_tokenizer.py']
 identity={'policy':'sensevoice-external-ctc-v1','workerSHA256':sha(pathlib.Path(__file__)),'nativeHelperSHA256':sha(pathlib.Path(__file__).with_name('local-funasr-transcribe.py')),'modelRepository':manifest['repository'],'modelRevision':manifest['revision'],'modelFiles':{row['file']:row['sha256'] for row in manifest['files']},'toolkitCodeSHA256':{f:sha(code/f) for f in paths},'funasrVersion':funasr.__version__,'torchVersion':torch.__version__,'device':'cpu','threads':a.threads,'VAD':False,'trustRemoteCode':False}
 identity['modelId']='sensevoice-ctc-align-'+hashlib.sha256(json.dumps(identity,sort_keys=True).encode()).hexdigest()
 loaded=None
 for line in sys.stdin:
  request={}
  try:
   assert len(line)<=65536;request=json.loads(line)
   if request.get('op')=='identity':print(json.dumps({'requestId':request['requestId'],'modelId':identity['modelId'],'identity':identity}),flush=True);continue
   assert request.get('op')=='align';wav=pathlib.Path(request['path']);assert wav.is_file() and not wav.is_symlink()
   text=request['text'];assert isinstance(text,str) and 0<len(text)<=16000
   with wave.open(str(wav)) as f:
    samples=f.readframes(f.getnframes());digital_silence=not any(samples);duration=f.getnframes()/f.getframerate();assert f.getframerate()==16000 and f.getnchannels()==1 and f.getsampwidth()==2 and 0<duration<=180
   if loaded is None:
    with contextlib.redirect_stdout(sys.stderr):loaded=AutoModel(model=str(directory),device='cpu',ncpu=a.threads,trust_remote_code=False,disable_update=True,disable_pbar=True,log_level='ERROR')
   captured=[];handle=loaded.model.encoder.register_forward_hook(lambda module,inputs,outputs:captured.append(outputs))
   started=time.monotonic();before=resource.getrusage(resource.RUSAGE_SELF)
   try:
    with contextlib.redirect_stdout(sys.stderr),torch.inference_mode():
     raw=loaded.generate(input=str(wav),language='zh',use_itn=False,output_timestamp=True,batch_size=1,disable_pbar=True)[0]
     assert len(captured)==1
     encoded,lengths=captured[0][:2];length=int(lengths[0]);logits=loaded.model.ctc.log_softmax(encoded)[0,4:length,:].float()
     frontend=loaded.kwargs['frontend'];step=frontend.frame_shift*frontend.lfr_n/1000;assert abs(step-.06)<1e-9
     clean=''.join(text.split());tokenizer=loaded.kwargs['tokenizer'];ids=tokenizer.sp.encode(clean,out_type=int);pieces=tokenizer.sp.encode(clean,out_type=str)
     assert len(ids)==len(pieces) and 0<len(ids)<=min(4000,logits.shape[0]) and all(x!=loaded.model.blank_id for x in ids)
     target=torch.tensor([ids],dtype=torch.long,device=logits.device)
     alignment=ctc_forced_align(logits.unsqueeze(0),target,torch.tensor([logits.shape[0]],device=logits.device),torch.tensor([len(ids)],device=logits.device),blank=loaded.model.blank_id,ignore_id=loaded.model.ignore_id)[0].tolist()
     from itertools import groupby
     words=[];cursor=0;token_index=0;argmax=logits.argmax(-1)
     for label,group in groupby(alignment):
      end=cursor+len(list(group))
      if label!=loaded.model.blank_id:
       assert token_index<len(ids) and label==ids[token_index]
       piece=pieces[token_index];begin=max(0,cursor*step-.03);finish=min(duration,end*step-.03)
       if piece!='▁':
        frames=argmax[cursor:end];support=int((frames==label).sum().item());words.append({'text':piece.lstrip('▁'),'start':begin,'end':finish,'supported':support>0 and finish>begin,'greedySupportedFrames':support,'ctcFrames':end-cursor,'maximumTargetPosterior':float(logits[cursor:end,label].exp().max().item())})
       token_index+=1
      cursor=end
     assert token_index==len(ids)
   finally:handle.remove()
   native=native_module.aligned_result(raw,duration,'sensevoice-small',[])
   if digital_silence:native.update(alignmentValid=False,alignmentReason='digital-silence-negative')
   for value in [native]:value.update(duration=duration,realInference=True,modelId=identity['modelId'],identity=identity,alignmentPolicy='sensevoice-native-ctc-fallback-v1')
   after=resource.getrusage(resource.RUSAGE_SELF)
   result={'requestId':request['requestId'],'realInference':True,'modelId':identity['modelId'],'identity':identity,'duration':duration,'text':clean,'words':words,'alignmentValid':not digital_silence and bool(words) and all(w['supported'] for w in words),'alignmentReason':None if words and all(w['supported'] for w in words) else 'external-text-not-backed-by-CTC-emissions','alignmentMethod':'Official FunASR CTC forced alignment to externally supplied ASR text','alignmentPolicy':identity['policy'],'native':native,'noVADOrConcatenation':True,'frameStepSeconds':step,'speechQueryFramesRemoved':4,'networkRequests':0,'resource':{'wallSeconds':time.monotonic()-started,'CPUSeconds':after.ru_utime+after.ru_stime-before.ru_utime-before.ru_stime}}
   print(json.dumps(result,ensure_ascii=False),flush=True)
  except Exception as e:print(json.dumps({'requestId':request.get('requestId'),'error':type(e).__name__+': '+str(e)},ensure_ascii=False),flush=True)
if __name__=='__main__':main()
