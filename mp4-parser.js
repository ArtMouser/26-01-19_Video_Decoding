import fs from 'fs';
import { parseSPS, decodePicTiming, getTimecodeFromPicTiming, getFPSFromSPS } from './pic-timing-decoder.js';

export class MP4Parser {
  constructor(filePath) {
    this.filePath = filePath;
    this.fd = null;
    this.timescale = 90000; // Default timescale (90kHz)
    this.sampleTimes = null;
    this.spsParams = null; // Store parsed SPS for pic_timing decoding
  }

  open() {
    this.fd = fs.openSync(this.filePath, 'r');
    this.parseTimingInfo();
  }

  parseTimingInfo() {
    // Get timescale from mdhd
    const mdhd = this.findBoxRecursive('mdhd');
    if (mdhd) {
      const mdhdData = this.readBoxData(mdhd);
      const version = mdhdData[0];
      if (version === 0) {
        this.timescale = mdhdData.readUInt32BE(12);
      } else if (version === 1) {
        this.timescale = mdhdData.readUInt32BE(20);
      }
    }

    // Parse stts (decoding time to sample)
    const stts = this.findBoxRecursive('stts');
    if (!stts) return;

    const sttsData = this.readBoxData(stts);
    const entryCount = sttsData.readUInt32BE(4);
    
    const sampleTimes = [];
    let currentTime = 0;
    let offset = 8;

    for (let i = 0; i < entryCount; i++) {
      const sampleCount = sttsData.readUInt32BE(offset);
      const sampleDelta = sttsData.readUInt32BE(offset + 4);
      
      for (let j = 0; j < sampleCount; j++) {
        sampleTimes.push({
          dts: currentTime,
          pts: currentTime, // Will be adjusted by ctts if present
          duration: sampleDelta
        });
        currentTime += sampleDelta;
      }
      
      offset += 8;
    }

    // Parse ctts (composition time to sample) - PTS offset from DTS
    const ctts = this.findBoxRecursive('ctts');
    if (ctts) {
      const cttsData = this.readBoxData(ctts);
      const version = cttsData[0];
      const cttsEntryCount = cttsData.readUInt32BE(4);
      
      let sampleIndex = 0;
      let cttsOffset = 8;

      for (let i = 0; i < cttsEntryCount; i++) {
        const sampleCount = cttsData.readUInt32BE(cttsOffset);
        let compositionOffset;
        
        if (version === 0) {
          compositionOffset = cttsData.readUInt32BE(cttsOffset + 4);
        } else {
          compositionOffset = cttsData.readInt32BE(cttsOffset + 4);
        }
        
        for (let j = 0; j < sampleCount && sampleIndex < sampleTimes.length; j++) {
          sampleTimes[sampleIndex].pts = sampleTimes[sampleIndex].dts + compositionOffset;
          sampleIndex++;
        }
        
        cttsOffset += 8;
      }
    }

    this.sampleTimes = sampleTimes;
  }

  close() {
    if (this.fd) fs.closeSync(this.fd);
  }

  readBox(offset) {
    const header = Buffer.alloc(8);
    fs.readSync(this.fd, header, 0, 8, offset);
    
    let size = header.readUInt32BE(0);
    const type = header.toString('ascii', 4, 8);
    let headerSize = 8;

    if (size === 1) {
      const largeSize = Buffer.alloc(8);
      fs.readSync(this.fd, largeSize, 0, 8, offset + 8);
      size = Number(largeSize.readBigUInt64BE(0));
      headerSize = 16;
    }

    return { type, size, headerSize, offset };
  }

  findBox(type, startOffset = 0, maxOffset = null) {
    const stats = fs.fstatSync(this.fd);
    const fileSize = stats.size;
    let offset = startOffset;

    while (offset < (maxOffset || fileSize)) {
      const box = this.readBox(offset);
      if (box.type === type) return box;
      offset += box.size;
    }
    return null;
  }

  findBoxRecursive(type, startOffset = 0, maxOffset = null) {
    const stats = fs.fstatSync(this.fd);
    const fileSize = stats.size;
    let offset = startOffset;

    while (offset < (maxOffset || fileSize)) {
      const box = this.readBox(offset);
      
      if (box.type === type) return box;
      
      if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(box.type)) {
        const found = this.findBoxRecursive(type, offset + box.headerSize, offset + box.size);
        if (found) return found;
      }
      
      offset += box.size;
    }
    return null;
  }

  readBoxData(box) {
    const data = Buffer.alloc(box.size - box.headerSize);
    fs.readSync(this.fd, data, 0, data.length, box.offset + box.headerSize);
    return data;
  }

  getSampleData(sampleNumber) {
    const stco = this.findBoxRecursive('stco');
    const stsz = this.findBoxRecursive('stsz');
    
    if (!stco || !stsz) return null;

    const stcoData = this.readBoxData(stco);
    const stszData = this.readBoxData(stsz);

    const chunkCount = stcoData.readUInt32BE(4);
    const sampleSize = stszData.readUInt32BE(4);
    const sampleCount = stszData.readUInt32BE(8);

    if (sampleNumber >= sampleCount) return null;

    // Get timing info for this sample
    let timing = null;
    if (this.sampleTimes && sampleNumber < this.sampleTimes.length) {
      timing = this.sampleTimes[sampleNumber];
    }

    let size = sampleSize;
    if (size === 0) {
      size = stszData.readUInt32BE(12 + sampleNumber * 4);
    }

    const stsc = this.findBoxRecursive('stsc');
    const stscData = this.readBoxData(stsc);
    const entryCount = stscData.readUInt32BE(4);

    let samplesPerChunk = 1;
    let currentSample = 0;
    let chunkIndex = 0;

    for (let i = 0; i < entryCount; i++) {
      const firstChunk = stscData.readUInt32BE(8 + i * 12) - 1;
      samplesPerChunk = stscData.readUInt32BE(8 + i * 12 + 4);
      
      if (i < entryCount - 1) {
        const nextChunk = stscData.readUInt32BE(8 + (i + 1) * 12) - 1;
        const samplesInRange = (nextChunk - firstChunk) * samplesPerChunk;
        
        if (currentSample + samplesInRange > sampleNumber) {
          chunkIndex = firstChunk + Math.floor((sampleNumber - currentSample) / samplesPerChunk);
          break;
        }
        currentSample += samplesInRange;
      } else {
        chunkIndex = firstChunk + Math.floor((sampleNumber - currentSample) / samplesPerChunk);
      }
    }

    const chunkOffset = stcoData.readUInt32BE(8 + chunkIndex * 4);
    const sampleIndexInChunk = (sampleNumber - currentSample) % samplesPerChunk;
    
    let offset = chunkOffset;
    for (let i = 0; i < sampleIndexInChunk; i++) {
      const sz = sampleSize || stszData.readUInt32BE(12 + (sampleNumber - sampleIndexInChunk + i) * 4);
      offset += sz;
    }

    const data = Buffer.alloc(size);
    fs.readSync(this.fd, data, 0, size, offset);
    
    return {
      data,
      timing: timing ? {
        pts: timing.pts,
        dts: timing.dts,
        duration: timing.duration,
        timescale: this.timescale
      } : null
    };
  }

  extractNALUnits(data) {
    const nalUnits = [];
    let offset = 0;

    while (offset < data.length - 4) {
      const nalSize = data.readUInt32BE(offset);
      offset += 4;

      if (offset + nalSize > data.length) break;

      const nalUnit = data.subarray(offset, offset + nalSize);
      const nalType = nalUnit[0] & 0x1F;
      
      // Parse SPS (type 7) to extract parameters needed for pic_timing
      if (nalType === 7 && !this.spsParams) {
        try {
          this.spsParams = parseSPS(nalUnit);
        } catch (e) {
          console.error('Failed to parse SPS:', e.message);
        }
      }
      
      nalUnits.push({ type: nalType, data: nalUnit });
      offset += nalSize;
    }

    return nalUnits;
  }

  parseSEITimecode(seiData) {
    let offset = 1;
    
    while (offset < seiData.length - 1) {
      let payloadType = 0;
      while (offset < seiData.length && seiData[offset] === 0xFF) {
        payloadType += 255;
        offset++;
      }
      if (offset < seiData.length) {
        payloadType += seiData[offset++];
      }

      let payloadSize = 0;
      while (offset < seiData.length && seiData[offset] === 0xFF) {
        payloadSize += 255;
        offset++;
      }
      if (offset < seiData.length) {
        payloadSize += seiData[offset++];
      }

      if (offset + payloadSize > seiData.length) break;

      // pic_timing (type 1) - contains embedded timecode
      if (payloadType === 1 && this.spsParams) {
        try {
          const payload = seiData.subarray(offset, offset + payloadSize);
          const picTiming = decodePicTiming(payload, this.spsParams);
          const timecode = getTimecodeFromPicTiming(picTiming);
          if (timecode) {
            return { type: 'pic_timing', timecode, picTiming };
          }
        } catch (e) {
          console.error('Failed to decode pic_timing:', e.message);
        }
      }

      // User data unregistered (type 5) or time code (type 136) - legacy support
      if ((payloadType === 5 || payloadType === 136) && payloadSize >= 20) {
        const payload = seiData.subarray(offset, offset + payloadSize);
        if (payloadSize >= 20) {
          return { type: 'legacy', data: payload.subarray(16, 20) };
        }
      }

      offset += payloadSize;
    }

    return null;
  }
  
  getFPS() {
    if (this.spsParams) {
      return getFPSFromSPS(this.spsParams);
    }
    return null;
  }
}

