import subprocess, soundfile as sf, numpy as np
V="../NeverDark_Demo.mp4"
T=[1.03,5.57,11.17,18.03,25.4,33.33,39.27,44.33,50.63,57.37,63.8,69.93,76.93,84.8,91.0,99.03,105.47,112.57,119.2,127.63,134.4,141.47,147.2,152.0,165.0,173.8,181.53,189.33]
END=198.0
cuts=[0.0]+[t-0.1 for t in T[1:]]+[END]
sr=24000; audio=[]; S=0.0; segs=[]
for i in range(28):
    a,_=sf.read(f"l{i:02d}.wav"); d=len(a)/sr
    off=T[i]+0.3-cuts[i]
    L=cuts[i+1]-cuts[i]
    tail=0.6 if i<27 else 1.5
    pad=max(0.0, off+d+tail-L)
    segs.append((cuts[i],cuts[i+1],pad))
    audio.append((S+off,a)); S+=L+pad
print("total",round(S,1))
out=np.zeros(int((S+1)*sr))
for st,a in audio:
    j=int(st*sr); out[j:j+len(a)]+=a
out=out/np.abs(out).max()*0.9
sf.write("vo.wav",out[:int(S*sr)],sr)
lst=open("list.txt","w")
for i,(a,b,p) in enumerate(segs):
    vf=f"trim={a}:{b},setpts=PTS-STARTPTS"+(f",tpad=stop_mode=clone:stop_duration={p:.3f}" if p>0 else "")
    subprocess.run(["ffmpeg","-v","error","-y","-i",V,"-vf",vf,"-an","-c:v","libx264","-crf","20","-preset","veryfast","-pix_fmt","yuv420p","-r","30",f"s{i:02d}.mp4"],check=True)
    lst.write(f"file 's{i:02d}.mp4'\n")
lst.close()
subprocess.run(["ffmpeg","-v","error","-y","-f","concat","-safe","0","-i","list.txt","-i","vo.wav","-c:v","copy","-c:a","aac","-b:a","160k","-shortest","NeverDark_Demo_Narrated.mp4"],check=True)
