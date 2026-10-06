"""Pinned official public model files only. No media input, auth or inference."""
import argparse,concurrent.futures,hashlib,json,pathlib,time,urllib.request
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--models-root',type=pathlib.Path,required=True)
parser.add_argument('--manifest-dir',type=pathlib.Path,default=pathlib.Path(__file__).resolve().parent/'manifests')
args=parser.parse_args();evidence=args.manifest_dir;target=args.models_root
def digest(p,algorithm='sha256'):
 h=hashlib.new(algorithm)
 with p.open('rb') as f:
  for block in iter(lambda:f.read(1024*1024),b''):h.update(block)
 return h.hexdigest()
def one(name):
 manifest=json.loads((evidence/(name+'-files.json')).read_text());repo=manifest['repo'];revision=manifest['revision'];directory=target/name;directory.mkdir(parents=True,exist_ok=True)
 assert repo in ('FunAudioLLM/SenseVoiceSmall','funasr/paraformer-zh') and len(revision)==40
 rows=[]
 for row in manifest['files']:
  filename=row['rfilename'];assert '/' not in filename and filename not in ('model.py','demo.py','requirements.txt')
  path=directory/filename;partial=directory/(filename+'.partial');size=row['size'];assert 0<size<=1024*1024*1024
  if not path.exists():
   for attempt in range(3):
    start=partial.stat().st_size if partial.exists() else 0
    if start==size:break
    if start>size:raise ValueError('Unexpected partial size; preserved')
    # Official ModelScope mirrors have the same model bytes (bounded prefix
    # checked before switching). Complete LFS SHA256 from the pinned HF
    # snapshot remains mandatory; mutable mirror content cannot be executed.
    if filename=='model.pt':
     mirror='iic/SenseVoiceSmall' if repo=='FunAudioLLM/SenseVoiceSmall' else 'iic/speech_paraformer-large_asr_nat-zh-cn-16k-common-vocab8404-pytorch'
     url='https://www.modelscope.cn/api/v1/models/'+mirror+'/repo?Revision=master&FilePath=model.pt'
    else:url='https://huggingface.co/'+repo+'/resolve/'+revision+'/'+filename
    request=urllib.request.Request(url,headers={'Range':f'bytes={start}-{size-1}','Accept-Encoding':'identity'})
    try:
     with urllib.request.urlopen(request,timeout=60) as response:
      if start and (response.status!=206 or response.headers.get('Content-Range')!=f'bytes {start}-{size-1}/{size}'):
       raise ValueError('Resume Range not honored; partial preserved')
      if response.status not in (200,206):raise ValueError('Unexpected public model response')
      if response.headers.get('Content-Length') not in (None,str(size-start)):raise ValueError('Model size mismatch')
      mode='ab' if start else 'xb';received=start;last=time.monotonic()
      with partial.open(mode) as output:
       while received<size:
        block=response.read(min(1024*1024,size-received))
        if not block:raise RuntimeError('Short model body')
        output.write(block);received+=len(block)
        if time.monotonic()-last>30:print(name,filename,received,'/',size,flush=True);last=time.monotonic()
     break
    except (OSError,RuntimeError) as error:
     print(name,filename,'bounded download attempt',attempt+1,'stopped:',type(error).__name__,flush=True)
     if attempt==2:raise RuntimeError('Official model download incomplete; partial preserved') from None
   assert partial.stat().st_size==size
   if 'lfs' in row:
    if digest(partial)!=row['lfs']['sha256']:raise ValueError('Official model SHA256 mismatch; partial preserved')
   else:
    h=hashlib.sha1();h.update(f'blob {size}\0'.encode());h.update(partial.read_bytes())
    if h.hexdigest()!=row['blobId']:raise ValueError('Official Git blob hash mismatch')
   partial.rename(path)
  if path.stat().st_size!=size or ('lfs' in row and digest(path)!=row['lfs']['sha256']):raise ValueError('Existing model file differs; preserved')
  rows.append({'file':filename,'bytes':size,'sha256':digest(path),'path':str(path)})
  print(name,filename,'verified',size,flush=True)
 result={'repository':repo,'revision':revision,'files':rows,'downloadedOnlyPublicModelArtifacts':True,'remotePythonCodeDownloadedOrExecuted':False}
 (directory/'pinned-files.json').write_text(json.dumps(result,indent=2)+'\n');return result
with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
 results=list(executor.map(one,['FunAudioLLM-SenseVoiceSmall','funasr-paraformer-zh']))
(target/'model-download-manifest.json').write_text(json.dumps(results,indent=2)+'\n')
print('Both official model snapshots verified; no real media uploaded or ASR performed.',flush=True)
