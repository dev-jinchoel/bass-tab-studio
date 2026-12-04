// Model I/O for the four-source HTDemucs ONNX export. Only the bass output is
// retained between segments, including on long recordings.
export async function separateBass(session, ort, dsp, left, right, onSegment) {
  const {TRAINING_SAMPLES:size, MODEL_SPEC_BINS:bins, MODEL_SPEC_FRAMES:frames, SEGMENT_OVERLAP} = dsp.CONSTANTS;
  const bassIndex=dsp.CONSTANTS.TRACKS.indexOf('bass');
  if(bassIndex<0||!left.length||left.length!==right.length)throw new Error('스테레오 입력 형식을 확인해 주세요.');
  const overlap=Math.round(size*SEGMENT_OVERLAP), stride=size-overlap;
  const segments=1+Math.max(0,Math.ceil((left.length-size)/stride));
  const bass=new Float32Array(left.length),weights=new Float32Array(left.length);
  for(let segment=0;segment<segments;segment++){
    const start=segment*stride,end=Math.min(start+size,left.length),length=end-start;
    const input=dsp.prepareModelInput(left.subarray(start,end),right.subarray(start,end));
    const waveform=new ort.Tensor('float32',input.waveform,[1,2,size]);
    const spectrogram=new ort.Tensor('float32',input.magSpec,[1,4,bins,frames]);
    let result;
    try{
      result=await session.run({[session.inputNames[0]]:waveform,[session.inputNames[1]]:spectrogram});
      const outputs=Object.values(result);
      const time=outputs.find(t=>t.dims.length===4&&t.dims[2]===2);
      const frequency=outputs.find(t=>t.dims.length===5&&t.dims[2]===4);
      if(!time||!frequency||time.dims[3]!==size)throw new Error('분리 모델의 출력이 맞지 않아요.');
      const plane=bins*frames;
      const component=c=>frequency.data.subarray((bassIndex*4+c)*plane,(bassIndex*4+c+1)*plane);
      const spectralBass=dsp.standaloneIspec({leftReal:component(0),leftImag:component(1),rightReal:component(2),rightImag:component(3)},size);
      const l=bassIndex*2*size,r=l+size,data=time.data;
      for(let i=0;i<length;i++){
        const fadeIn=segment?Math.min(1,(i+.5)/overlap):1;
        const fadeOut=segment<segments-1?Math.min(1,(length-i-.5)/overlap):1;
        const w=Math.min(fadeIn,fadeOut);
        bass[start+i]+=.5*w*(data[l+i]+data[r+i]+spectralBass.left[i]+spectralBass.right[i]);
        weights[start+i]+=w;
      }
    }finally{
      waveform.dispose();spectrogram.dispose();
      if(result)for(const tensor of Object.values(result))tensor.dispose();
    }
    onSegment?.(segment+1,segments);
  }
  for(let i=0;i<bass.length;i++)bass[i]/=weights[i]||1;
  return bass;
}
