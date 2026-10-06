"""Local bounded CPU FunASR JSON-lines worker, built-in code only, offline.

Each request supplies a local mono16k PCM WAV<=180s. Model directories are
pinned explicitly, not aliases; no VAD or punc model/network download is used.
"""
import argparse,contextlib,gc,hashlib,json,math,os,pathlib,resource,socket,sys,time,wave
from cif_alignment import install as install_cif_fix, VERSION as CIF_ALIGNMENT_VERSION
def sha(p):
 h=hashlib.sha256()
 with p.open('rb') as f:
  for block in iter(lambda:f.read(1024*1024),b''):h.update(block)
 return h.hexdigest()
def aligned_result(raw,duration,stage,captured):
 words=raw.get('words');timestamps=raw.get('timestamp')
 if words is None and stage=='paraformer-zh' and captured:
  words,timestamps=captured[-1]
 valid=isinstance(words,list) and isinstance(timestamps,list) and len(words)==len(timestamps) and 0<len(words)<=4000
 aligned=[];reason=None;previous=0;truncated=[]
 if valid:
  for i,(word,pair) in enumerate(zip(words,timestamps)):
   if not isinstance(word,str) or len(word)>100 or not isinstance(pair,(list,tuple)) or len(pair)!=2:
    reason='invalid-alignment-unit';break
   start,end=pair[0]/1000,pair[1]/1000
   if not all(isinstance(x,(int,float)) and math.isfinite(x) for x in (start,end)) or start<0 or end<=start or start<previous-1e-6 or end>duration+0.12:
    reason='alignment-outside-source-or-nonmonotonic';break
   if end>duration:
    if i==len(words)-1 and start<duration and end<=duration+.12:
     truncated.append({'text':word,'start':start,'end':end,'reason':'terminal-CIF-frame-overhang-unit-excluded'});break
    reason='alignment-overhang';break
   aligned.append({'text':word,'start':start,'end':end});previous=end
 else:reason='missing-or-mismatched-words-timestamps'
 if reason:aligned=[]
 return {'provider':stage+'-local','realInference':True,'text':raw.get('text',''),'raw':raw,'words':aligned,
   'alignmentValid':not reason and bool(aligned),'alignmentReason':reason,'alignmentComplete':not reason and not truncated,'excludedTerminalUnits':truncated,'originalAlignmentWords':words,'timestampUnits':'milliseconds in raw, seconds in words',
   'alignmentMethod':'CTC forced alignment to model hypothesis' if stage=='sensevoice-small' else 'CIF model timestamps with verified alpha/peak argument order',
   'tokenProbabilityAvailable':False,'displayTextUsedToIndexAlignment':False}
def main():
 p=argparse.ArgumentParser(description=__doc__);p.add_argument('--models-root',type=pathlib.Path,required=True);p.add_argument('--threads',type=int,default=4);p.add_argument('--diagnose-cif',action='store_true');a=p.parse_args()
 if a.threads not in range(1,9):raise ValueError('CPU thread bound')
 # Set before importing toolkit/hub libraries. Local input and model paths,
 # no remote aliases/token discovery or update checks are involved.
 os.environ.update(HF_HUB_OFFLINE='1',TRANSFORMERS_OFFLINE='1',HF_HUB_DISABLE_TELEMETRY='1',HF_HUB_DISABLE_IMPLICIT_TOKEN='1',TORCH_FORCE_WEIGHTS_ONLY_LOAD='1')
 os.environ['MODELSCOPE_CACHE']=str(a.models_root/'offline-modelscope-cache')
 os.environ['HF_HOME']=str(a.models_root/'offline-hf-cache')
 os.environ['TORCH_HOME']=str(a.models_root/'offline-torch-cache')
 os.environ['NUMBA_CACHE_DIR']=str(a.models_root/'offline-numba-cache')
 os.environ['XDG_CACHE_HOME']=str(a.models_root/'offline-toolkit-cache')
 network_attempts=[];original_connect=socket.socket.connect;original_connect_ex=socket.socket.connect_ex
 def blocked_connect(sock,address):
  if sock.family in (socket.AF_INET,socket.AF_INET6):
   network_attempts.append('AF_INET connect refused');raise RuntimeError('Local ASR network access refused')
  return original_connect(sock,address)
 def blocked_connect_ex(sock,address):
  if sock.family in (socket.AF_INET,socket.AF_INET6):
   network_attempts.append('AF_INET connect_ex refused');raise RuntimeError('Local ASR network access refused')
  return original_connect_ex(sock,address)
 socket.socket.connect=blocked_connect;socket.socket.connect_ex=blocked_connect_ex
 import torch
 torch.set_num_threads(a.threads);torch.set_num_interop_threads(1)
 with contextlib.redirect_stdout(sys.stderr):
  import funasr
  from funasr import AutoModel
  from funasr.utils import postprocess_utils
  from funasr.models.paraformer import model as paraformer_module
  cif_observations=install_cif_fix(paraformer_module,funasr.__version__,a.diagnose_cif)
 captured=[];original_post=postprocess_utils.sentence_postprocess
 def post(*args,**kwargs):
  result=original_post(*args,**kwargs)
  if len(result)==3 and isinstance(result[1],list):captured.append((result[2],result[1]))
  return result
 # Preserve the official postprocessor's actual paired units, instead of
 # reconstructing Paraformer alignments by indexing rendered Chinese text.
 postprocess_utils.sentence_postprocess=post
 identities={};loaded=None;active=None
 names={'sensevoice-small':'FunAudioLLM-SenseVoiceSmall','paraformer-zh':'funasr-paraformer-zh'}
 for line in sys.stdin:
  try:
   if len(line)>65536:raise ValueError('Request JSON bound')
   request=json.loads(line);stage=request['stage'];directory=(a.models_root/names[stage]).resolve()
   if stage not in identities:
    manifest=json.loads((directory/'pinned-files.json').read_text())
    for row in manifest['files']:
     file=directory/row['file']
     if file.stat().st_size!=row['bytes'] or sha(file)!=row['sha256']:raise ValueError('Pinned model file changed')
    code=pathlib.Path(funasr.__file__).parent
    paths=['models/sense_voice/model.py','models/sense_voice/utils/ctc_alignment.py','models/paraformer/model.py','utils/timestamp_tools.py','utils/postprocess_utils.py','auto/auto_model.py']
    code_hash={n:sha(code/n) for n in paths}
    identity={'modelRepository':manifest['repository'],'modelRevision':manifest['revision'],'funasrVersion':funasr.__version__,
      'torchVersion':torch.__version__,'modelFiles':{r['file']:r['sha256'] for r in manifest['files']},'toolkitCodeSHA256':code_hash,
      'workerSHA256':sha(pathlib.Path(__file__)),'alignmentPolicy':'sensevoice-native-ctc-v1' if stage=='sensevoice-small' else CIF_ALIGNMENT_VERSION,
      'alignmentHelperSHA256':sha(pathlib.Path(__file__).with_name('cif_alignment.py')),
      'device':'cpu','threads':a.threads,'trustRemoteCode':False,'useITN':False,'VAD':False,'punctuationModel':False}
    identity['modelId']=stage+'-'+hashlib.sha256(json.dumps(identity,sort_keys=True).encode()).hexdigest();identities[stage]=identity
   if request.get('op')=='identity':
    print(json.dumps({'requestId':request.get('requestId'),'modelId':identities[stage]['modelId'],'identity':identities[stage]},ensure_ascii=False),flush=True);continue
   wav=pathlib.Path(request['path'])
   if not wav.is_file() or wav.is_symlink():raise ValueError('Local regular WAV required')
   with wave.open(str(wav)) as f:
    duration=f.getnframes()/f.getframerate()
    if f.getframerate()!=16000 or f.getnchannels()!=1 or f.getsampwidth()!=2 or not 0<duration<=180:
     raise ValueError('Bounded mono16k16-bit PCM source required')
   cold=0
   if active!=stage:
    if loaded is not None:del loaded;gc.collect()
    start=time.monotonic()
    with contextlib.redirect_stdout(sys.stderr):
     loaded=AutoModel(model=str(directory),device='cpu',ncpu=a.threads,trust_remote_code=False,disable_update=True,disable_pbar=True,log_level='ERROR')
    cold=time.monotonic()-start;active=stage
   start=time.monotonic();before=resource.getrusage(resource.RUSAGE_SELF);captured.clear();cif_observations.clear()
   with contextlib.redirect_stdout(sys.stderr),torch.inference_mode():
    raw=loaded.generate(input=str(wav),language='zh',use_itn=False,output_timestamp=True,pred_timestamp=True,batch_size=1,disable_pbar=True)[0]
   inference=time.monotonic()-start;after=resource.getrusage(resource.RUSAGE_SELF)
   result=aligned_result(raw,duration,stage,captured)
   result['alignmentPolicy']=identities[stage]['alignmentPolicy']
   if stage=='paraformer-zh':result['cifDiagnostics']=list(cif_observations)
   result.update(requestId=request.get('requestId'),duration=duration,modelId=identities[stage]['modelId'],identity=identities[stage],
      pythonNetworkAccessBlocked=True,networkConnectionAttemptsRefused=len(network_attempts),
      resource={'coldModelLoadSeconds':cold,'inferenceAndAlignmentWallSeconds':inference,
        'inferenceAndAlignmentCPUSeconds':after.ru_utime+after.ru_stime-before.ru_utime-before.ru_stime,
        'processPeakRSSBytes':after.ru_maxrss if sys.platform=='darwin' else after.ru_maxrss*1024,
        'peakRSSScope':'Process high-water mark, includes toolkit and previous models; not per-model isolated RAM'})
   print(json.dumps(result,ensure_ascii=False),flush=True)
  except Exception as e:
   print(json.dumps({'error':type(e).__name__+': '+str(e),'requestId':request.get('requestId') if 'request' in locals() else None},ensure_ascii=False),flush=True)
if __name__=='__main__':main()
