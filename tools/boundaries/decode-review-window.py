"""Decode one exact bounded local review WAV. No ASR or network access."""
import argparse, hashlib, json, math, os, pathlib, subprocess, tempfile, wave

def decode(source, start, end, output, ffmpeg):
    if not all(math.isfinite(x) for x in (start, end)) or start < 0 or not 0 < end-start <= 180:
        raise ValueError('A source-time window of at most 180 seconds is required')
    if not source.is_file() or source.is_symlink() or output.exists():
        raise ValueError('Regular local source and a new output path are required')
    frames = round((end-start)*16000)
    with tempfile.TemporaryDirectory(prefix='abs-review-',dir=output.parent) as temporary:
        wav = pathlib.Path(temporary)/'window.wav'
        subprocess.run([ffmpeg,'-v','error','-nostdin','-ss',str(start),'-t',str(end-start),'-i',str(source),'-map','0:a:0','-vn','-af',f'aresample=16000,aformat=sample_fmts=s16:channel_layouts=mono,atrim=end_sample={frames},asetpts=PTS-STARTPTS','-ar','16000','-ac','1','-c:a','pcm_s16le',str(wav)],check=True,capture_output=True,timeout=60)
        with wave.open(str(wav)) as f:
            actual=f.getnframes()
            if (f.getframerate(),f.getnchannels(),f.getsampwidth(),actual)!=(16000,1,2,frames):
                raise ValueError(f'Decoded PCM count differs from exact source-time window: {actual}/{frames}; no output published')
            pcm=f.readframes(actual)
        # Exclusive creation preserves any concurrently created user artifact.
        with output.open('xb') as f: f.write(wav.read_bytes())
    return {'requestedRange':[start,end],'sampleRate':16000,'samples':actual,'duration':actual/16000,'pcmSHA256':hashlib.sha256(pcm).hexdigest(),'timestampsShifted':False,'newASR':0}

if __name__ == '__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('source',type=pathlib.Path);p.add_argument('output',type=pathlib.Path)
    p.add_argument('--start',type=float,required=True);p.add_argument('--end',type=float,required=True)
    p.add_argument('--ffmpeg',default=os.environ.get('FFMPEG_PATH','ffmpeg'))
    a=p.parse_args();print(json.dumps(decode(a.source,a.start,a.end,a.output,a.ffmpeg)))
