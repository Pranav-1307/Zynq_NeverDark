import soundfile as sf, sys
sys.path.insert(0,'')
from kokoro_onnx import Kokoro
k=Kokoro("tts/kokoro.onnx","tts/voices.bin")
voice=sys.argv[1]; speed=float(sys.argv[2])
for i,l in enumerate(open("lines.txt").read().strip().split("\n")):
    s,sr=k.create(l,voice=voice,speed=speed,lang="en-us")
    sf.write(f"l{i:02d}.wav",s,sr); print(i, round(len(s)/sr,2))
