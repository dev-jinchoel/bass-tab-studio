/* Local PCM capture. The output is always silence: captured sound is never monitored. */
'use strict';
class BassTabAudioProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const config=options?.processorOptions||{};
    this.recordSampleRate=Math.min(sampleRate,Math.max(8000,Number(config.recordSampleRate)||22050));
    this.maxFrames=Math.max(1,Math.min(Math.ceil(this.recordSampleRate*480),Math.floor(Number(config.maxFrames)||this.recordSampleRate*480)));
    this.chunkFrames=2048;
    this.stereo=config.stereo===true;this.rightChunk=this.stereo?new Float32Array(this.chunkFrames):null;this.previousRight=0;
    this.chunk=new Float32Array(this.chunkFrames);this.chunkLength=0;this.recordedFrames=0;
    this.recording=false;this.finished=false;this.inputIndex=0;this.nextOutput=0;this.previousSample=0;
    this.step=sampleRate/this.recordSampleRate;
    this.meterEnergy=0;this.meterPeak=0;this.meterFrames=0;
    this.port.onmessage=event=>this.command(event.data||{});
  }
  command(message) {
    if(message.type==='start'&&!this.finished) {
      this.chunkLength=0;this.recordedFrames=0;this.inputIndex=0;this.nextOutput=0;this.previousSample=0;this.recording=true;
    } else if(message.type==='pause') {
      this.recording=false;this.flush();
    } else if(message.type==='resume'&&!this.finished) {
      this.recording=true;
    } else if(message.type==='finish') {
      this.recording=false;this.finished=true;this.flush();
      this.port.postMessage({type:'complete',frames:this.recordedFrames});
    } else if(message.type==='cancel') {
      this.recording=false;this.finished=true;this.chunkLength=0;
    }
  }
  flush() {
    if(!this.chunkLength)return;
    const samples=this.chunk.slice(0,this.chunkLength),right=this.rightChunk?.slice(0,this.chunkLength);this.chunkLength=0;
    this.port.postMessage({type:'chunk',samples,right},right?[samples.buffer,right.buffer]:[samples.buffer]);
  }
  append(value,right) {
    if(this.recordedFrames>=this.maxFrames)return;
    if(this.rightChunk)this.rightChunk[this.chunkLength]=Number.isFinite(right)?right:0;
    this.chunk[this.chunkLength++]=Number.isFinite(value)?value:0;this.recordedFrames++;
    if(this.chunkLength===this.chunkFrames)this.flush();
    if(this.recordedFrames>=this.maxFrames) {
      this.recording=false;this.finished=true;this.flush();
      this.port.postMessage({type:'limit',frames:this.recordedFrames});
    }
  }
  process(inputs,outputs) {
    for(const output of outputs)for(const channel of output)channel.fill(0);
    const channels=inputs[0]||[],length=channels[0]?.length||outputs[0]?.[0]?.length||128;
    for(let i=0;i<length;i++) {
      let main=0;
      if(this.stereo)main=channels[0]?.[i]||0;
      else if(channels.length){
        for(const channel of channels)main+=Number.isFinite(channel[i])?channel[i]:0;
        main/=channels.length;
      }
      const right=this.stereo?(channels[1]?.[i]??main):main;
      this.meterEnergy+=(main*main+right*right)*.5;
      this.meterPeak=Math.max(this.meterPeak,Math.abs(main),Math.abs(right));this.meterFrames++;
      if(this.recording) {
        while(this.recording&&this.nextOutput<=this.inputIndex) {
          const fraction=this.inputIndex?Math.max(0,Math.min(1,this.nextOutput-(this.inputIndex-1))):1;
          this.append(this.previousSample+(main-this.previousSample)*fraction,this.previousRight+(right-this.previousRight)*fraction);
          this.nextOutput+=this.step;
        }
        this.inputIndex++;this.previousSample=main;this.previousRight=right;
      }
      if(this.meterFrames>=sampleRate/10) {
        this.port.postMessage({type:'meter',rms:Math.sqrt(this.meterEnergy/this.meterFrames),peak:this.meterPeak,frames:this.recordedFrames});
        this.meterEnergy=0;this.meterPeak=0;this.meterFrames=0;
      }
    }
    return true;
  }
}
registerProcessor('bass-tab-audio-capture',BassTabAudioProcessor);
