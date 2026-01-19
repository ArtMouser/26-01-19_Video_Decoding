import fs from 'fs';

export class TSParser {
  constructor(filePath) {
    this.filePath = filePath;
    this.fd = null;
    this.packetSize = 188;
    this.videoPID = null;
    this.pesBuffer = Buffer.alloc(0);
    this.currentPTS = null;
    this.currentDTS = null;
  }

  open() {
    this.fd = fs.openSync(this.filePath, 'r');
    this.findVideoPID();
  }

  close() {
    if (this.fd) fs.closeSync(this.fd);
  }

  findVideoPID() {
    const buffer = Buffer.alloc(this.packetSize * 100);
    fs.readSync(this.fd, buffer, 0, buffer.length, 0);
    
    for (let i = 0; i < buffer.length; i += this.packetSize) {
      if (buffer[i] !== 0x47) continue;
      
      const pid = ((buffer[i + 1] & 0x1F) << 8) | buffer[i + 2];
      const hasPayload = (buffer[i + 3] & 0x10) !== 0;
      const payloadStart = (buffer[i + 1] & 0x40) !== 0;
      
      if (pid === 0) continue;
      if (!hasPayload || !payloadStart) continue;
      
      const adaptationField = (buffer[i + 3] & 0x20) !== 0;
      let payloadOffset = 4;
      
      if (adaptationField) {
        const adaptationLength = buffer[i + 4];
        payloadOffset += 1 + adaptationLength;
      }
      
      if (payloadOffset >= this.packetSize) continue;
      
      const pesStart = buffer[i + payloadOffset];
      if (pesStart === 0x00 && buffer[i + payloadOffset + 1] === 0x00 && buffer[i + payloadOffset + 2] === 0x01) {
        const streamId = buffer[i + payloadOffset + 3];
        if (streamId >= 0xE0 && streamId <= 0xEF) {
          this.videoPID = pid;
          break;
        }
      }
    }
  }

  parsePTS(data, offset) {
    // PTS is 33 bits encoded in 5 bytes with marker bits
    // Format: xxxx[32-30] 1 [29-15] 1 [14-0] 1
    if (offset + 5 > data.length) return null;
    
    const byte0 = data[offset];
    const byte1 = data[offset + 1];
    const byte2 = data[offset + 2];
    const byte3 = data[offset + 3];
    const byte4 = data[offset + 4];
    
    const pts = (
      ((byte0 & 0x0E) << 29) |
      ((byte1 & 0xFF) << 22) |
      ((byte2 & 0xFE) << 14) |
      ((byte3 & 0xFF) << 7) |
      ((byte4 & 0xFE) >> 1)
    );
    
    return pts;
  }

  *readFrames() {
    if (!this.videoPID) return;
    
    const stats = fs.fstatSync(this.fd);
    const fileSize = stats.size;
    const buffer = Buffer.alloc(this.packetSize);
    
    for (let offset = 0; offset < fileSize; offset += this.packetSize) {
      const bytesRead = fs.readSync(this.fd, buffer, 0, this.packetSize, offset);
      if (bytesRead < this.packetSize) break;
      if (buffer[0] !== 0x47) continue;
      
      const pid = ((buffer[1] & 0x1F) << 8) | buffer[2];
      if (pid !== this.videoPID) continue;
      
      const hasPayload = (buffer[3] & 0x10) !== 0;
      if (!hasPayload) continue;
      
      const payloadStart = (buffer[1] & 0x40) !== 0;
      const adaptationField = (buffer[3] & 0x20) !== 0;
      
      let payloadOffset = 4;
      if (adaptationField) {
        const adaptationLength = buffer[4];
        payloadOffset += 1 + adaptationLength;
      }
      
      if (payloadOffset >= this.packetSize) continue;
      
      const payload = buffer.subarray(payloadOffset);
      
      if (payloadStart) {
        if (this.pesBuffer.length > 0) {
          const nalUnits = this.extractNALUnits(this.pesBuffer);
          if (nalUnits.length > 0) {
            yield { 
              nalUnits, 
              pts: this.currentPTS,
              dts: this.currentDTS
            };
          }
        }
        
        // Extract PTS/DTS from new PES packet
        if (payload.length >= 9 && payload[0] === 0x00 && payload[1] === 0x00 && payload[2] === 0x01) {
          const ptsFlags = (payload[7] & 0xC0) >> 6;
          
          if (ptsFlags === 0x02 || ptsFlags === 0x03) {
            // PTS present
            this.currentPTS = this.parsePTS(payload, 9);
          }
          
          if (ptsFlags === 0x03) {
            // DTS also present
            this.currentDTS = this.parsePTS(payload, 14);
          } else {
            this.currentDTS = this.currentPTS;
          }
        }
        
        this.pesBuffer = Buffer.from(payload);
      } else {
        this.pesBuffer = Buffer.concat([this.pesBuffer, payload]);
      }
    }
    
    if (this.pesBuffer.length > 0) {
      const nalUnits = this.extractNALUnits(this.pesBuffer);
      if (nalUnits.length > 0) {
        yield { 
          nalUnits, 
          pts: this.currentPTS,
          dts: this.currentDTS
        };
      }
    }
  }

  extractNALUnits(pesData) {
    const nalUnits = [];
    let offset = 0;
    
    if (pesData[0] === 0x00 && pesData[1] === 0x00 && pesData[2] === 0x01) {
      const pesHeaderLength = pesData[8];
      offset = 9 + pesHeaderLength;
    }
    
    while (offset < pesData.length - 4) {
      if (pesData[offset] === 0x00 && pesData[offset + 1] === 0x00) {
        if (pesData[offset + 2] === 0x01) {
          const nalStart = offset + 3;
          let nalEnd = nalStart;
          
          for (let i = nalStart; i < pesData.length - 3; i++) {
            if (pesData[i] === 0x00 && pesData[i + 1] === 0x00 && (pesData[i + 2] === 0x01 || (pesData[i + 2] === 0x00 && pesData[i + 3] === 0x01))) {
              nalEnd = i;
              break;
            }
          }
          
          if (nalEnd === nalStart) nalEnd = pesData.length;
          
          const nalData = pesData.subarray(nalStart, nalEnd);
          const nalType = nalData[0] & 0x1F;
          
          nalUnits.push({ type: nalType, data: nalData });
          offset = nalEnd;
        } else if (pesData[offset + 2] === 0x00 && pesData[offset + 3] === 0x01) {
          offset += 1;
        } else {
          offset += 1;
        }
      } else {
        offset += 1;
      }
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

      if ((payloadType === 5 || payloadType === 136) && payloadSize >= 20) {
        const payload = seiData.subarray(offset, offset + payloadSize);
        if (payloadSize >= 20) {
          return payload.subarray(16, 20);
        }
      }

      offset += payloadSize;
    }

    return null;
  }
}

