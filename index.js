import { MP4Parser } from './mp4-parser.js';
import { TSParser } from './ts-parser.js';
import fs from 'fs';

const videoPath = process.argv[2] || './Video/original_1h.mp4';
const startFrame = parseInt(process.argv[3]) || 0;
const endFrame = parseInt(process.argv[4]) || 100;
const outputFile = process.argv[5] || 'frame_structure.txt';

const isTS = videoPath.toLowerCase().endsWith('.ts');
const parser = isTS ? new TSParser(videoPath) : new MP4Parser(videoPath);

const output = fs.createWriteStream(outputFile);

const nalTypeNames = {
  0: 'Unspecified',
  1: 'Coded slice (non-IDR)',
  2: 'Coded slice data partition A',
  3: 'Coded slice data partition B',
  4: 'Coded slice data partition C',
  5: 'Coded slice (IDR)',
  6: 'SEI',
  7: 'SPS',
  8: 'PPS',
  9: 'Access Unit Delimiter',
  10: 'End of sequence',
  11: 'End of stream',
  12: 'Filler data'
};

const seiTypeNames = {
  0: 'buffering_period',
  1: 'pic_timing',
  2: 'pan_scan_rect',
  3: 'filler_payload',
  4: 'user_data_registered_itu_t_t35',
  5: 'user_data_unregistered',
  136: 'time_code'
};

function formatHex(buffer, maxBytes = 32) {
  if (buffer.length === 0) return '(empty)';
  const limit = Math.min(buffer.length, maxBytes);
  const hex = buffer.subarray(0, limit).toString('hex').toUpperCase().match(/.{1,2}/g).join(' ');
  return buffer.length > maxBytes ? `${hex}... (${buffer.length} bytes total)` : hex;
}

function parseAUD(data) {
  if (data.length < 2) return null;
  const primaryPicType = (data[1] >> 5) & 0x07;
  const types = ['I', 'I, P', 'I, P, B', 'SI', 'SI, SP', 'I, SI', 'I, SI, P, SP', 'I, SI, P, SP, B'];
  return { primaryPicType, description: types[primaryPicType] || 'Unknown' };
}

function parseSPS(data) {
  try {
    if (data.length < 4) return null;
    
    const profileIdc = data[1];
    const levelIdc = data[3];
    
    const profiles = {
      66: 'Baseline',
      77: 'Main',
      88: 'Extended',
      100: 'High',
      110: 'High 10',
      122: 'High 4:2:2',
      244: 'High 4:4:4'
    };
    
    return {
      profile: profiles[profileIdc] || `Unknown (${profileIdc})`,
      level: (levelIdc / 10).toFixed(1),
      profileIdc,
      levelIdc
    };
  } catch (e) {
    return null;
  }
}

function parsePPS(data) {
  try {
    if (data.length < 2) return null;
    // PPS parsing is complex, just show basic info
    return {
      note: 'Picture Parameter Set - contains encoding parameters'
    };
  } catch (e) {
    return null;
  }
}

function parsePicTiming(data, picTimingDecoded = null) {
  try {
    if (picTimingDecoded) {
      // If we have a decoded pic_timing from the pic-timing-decoder, use it
      const result = {};
      
      if (picTimingDecoded.cpb_removal_delay !== undefined) {
        result.cpb_removal_delay = picTimingDecoded.cpb_removal_delay;
      }
      if (picTimingDecoded.dpb_output_delay !== undefined) {
        result.dpb_output_delay = picTimingDecoded.dpb_output_delay;
      }
      if (picTimingDecoded.pic_struct !== undefined) {
        result.pic_struct = picTimingDecoded.pic_struct;
      }
      
      // Show clock timestamp data if available
      if (picTimingDecoded.clock_timestamps && picTimingDecoded.clock_timestamps.length > 0) {
        const ct = picTimingDecoded.clock_timestamps[0];
        if (ct) {
          result.hours = ct.hours_value ?? 0;
          result.minutes = ct.minutes_value ?? 0;
          result.seconds = ct.seconds_value ?? 0;
          result.n_frames = ct.n_frames ?? 0;
          result.full_timestamp_flag = ct.full_timestamp_flag;
          result.counting_type = ct.counting_type;
        }
      }
      
      return Object.keys(result).length > 0 ? result : null;
    }
    
    if (data.length < 4) return null;
    
    // Fallback to simple parsing
    return { parsed: 'Picture timing data' };
  } catch (e) {
    return null;
  }
}

function parseBufferingPeriod(data) {
  try {
    if (data.length < 4) return null;
    return {
      note: 'HRD (Hypothetical Reference Decoder) buffering parameters'
    };
  } catch (e) {
    return null;
  }
}

function parseSEIPayloads(seiData) {
  const payloads = [];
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

    const payloadData = seiData.subarray(offset, offset + payloadSize);

    payloads.push({
      type: payloadType,
      typeName: seiTypeNames[payloadType] || 'unknown',
      size: payloadSize,
      data: payloadData
    });

    offset += payloadSize;
  }
  
  return payloads;
}

parser.open();

// Calculate FPS and video info
let fps = 60; // Default
let totalFrames = 0;
let duration = 0;

if (!isTS && parser.sampleTimes) {
  totalFrames = parser.sampleTimes.length;
  if (totalFrames > 1) {
    const lastSample = parser.sampleTimes[totalFrames - 1];
    duration = (lastSample.dts + lastSample.duration) / parser.timescale;
    fps = totalFrames / duration;
  }
}

output.write(`Video Frame Structure Analysis\n`);
output.write(`${'='.repeat(80)}\n`);
output.write(`Video: ${videoPath}\n`);
output.write(`Format: ${isTS ? 'MPEG Transport Stream' : 'MP4 Container'}\n`);
if (!isTS) {
  output.write(`Frame Rate: ${fps.toFixed(2)} fps\n`);
  output.write(`Total Frames: ${totalFrames}\n`);
  output.write(`Duration: ${duration.toFixed(2)}s (${Math.floor(duration / 3600)}:${String(Math.floor((duration % 3600) / 60)).padStart(2, '0')}:${String(Math.floor(duration % 60)).padStart(2, '0')})\n`);
}
output.write(`Frame Range: ${startFrame} - ${endFrame}\n`);
output.write(`${'='.repeat(80)}\n\n`);

if (isTS) {
  let frameIndex = 0;
  for (const frameData of parser.readFrames()) {
    const { nalUnits, pts, dts } = frameData;
    
    // Calculate actual frame number from PTS/DTS
    // PTS/DTS are in 90kHz units, so divide by 90000 to get seconds
    const timestamp = dts || pts || 0;
    const timestampSeconds = timestamp / 90000;
    const actualFrameNumber = Math.round(timestampSeconds * fps);
    
    if (frameIndex > endFrame) break;
    if (frameIndex < startFrame) {
      frameIndex++;
      continue;
    }

    // Try to extract embedded timecode from SEI pic_timing
    let embeddedTimecode = null;
    let timecodeData = null;
    for (const nal of nalUnits) {
      if (nal.type === 6) {
        timecodeData = parser.parseSEITimecode(nal.data);
        if (timecodeData && timecodeData.type === 'pic_timing') {
          embeddedTimecode = timecodeData.timecode;
          break;
        }
      }
    }

    // Use embedded timecode if available, otherwise calculate from PTS/DTS
    let timecode;
    if (embeddedTimecode) {
      timecode = embeddedTimecode;
    } else {
      const framesPerHour = Math.round(fps) * 3600;
      const framesPerMinute = Math.round(fps) * 60;
      const hours = Math.floor(actualFrameNumber / framesPerHour);
      const minutes = Math.floor((actualFrameNumber % framesPerHour) / framesPerMinute);
      const seconds = Math.floor((actualFrameNumber % framesPerMinute) / Math.round(fps));
      const frames = actualFrameNumber % Math.round(fps);
      timecode = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}:${String(frames).padStart(2, '0')}`;
    }

    output.write(`Frame ${actualFrameNumber} (Segment frame ${frameIndex})\n`);
    output.write(`${'-'.repeat(80)}\n`);
    output.write(`PTS: ${pts || 'N/A'} (${timestampSeconds.toFixed(6)}s)\n`);
    output.write(`DTS: ${dts || 'N/A'} (${(dts ? dts / 90000 : 0).toFixed(6)}s)\n`);
    output.write(`Timecode: ${timecode}\n`);
    output.write(`NAL Units: ${nalUnits.length}\n\n`);

    nalUnits.forEach((nal, idx) => {
      output.write(`  NAL Unit ${idx + 1}:\n`);
      output.write(`    Type: ${nal.type} (${nalTypeNames[nal.type] || 'Unknown'})\n`);
      output.write(`    Size: ${nal.data.length} bytes\n`);
      
      // Parse and show readable values
      let parsed = null;
      switch (nal.type) {
        case 7: parsed = parseSPS(nal.data); break;
        case 8: parsed = parsePPS(nal.data); break;
        case 9: parsed = parseAUD(nal.data); break;
      }
      
      if (parsed) {
        output.write(`    Parsed:\n`);
        Object.entries(parsed).forEach(([key, value]) => {
          output.write(`      ${key}: ${value}\n`);
        });
      }
      
      // Show hex for small NAL units
      if (nal.data.length <= 64 && nal.type !== 5 && nal.type !== 1) {
        output.write(`    Data: ${formatHex(nal.data, 64)}\n`);
      } else if (nal.data.length > 64 && nal.data.length < 1000) {
        output.write(`    Data (first 32 bytes): ${formatHex(nal.data, 32)}\n`);
      }
      
      if (nal.type === 6) {
        const seiPayloads = parseSEIPayloads(nal.data);
        if (seiPayloads.length > 0) {
          output.write(`    SEI Payloads:\n`);
          seiPayloads.forEach((payload) => {
            output.write(`      - Type ${payload.type} (${payload.typeName}), Size: ${payload.size} bytes\n`);
            
            // Parse SEI payload
            let seiParsed = null;
            switch (payload.type) {
              case 0: seiParsed = parseBufferingPeriod(payload.data); break;
              case 1: 
                // For pic_timing, use decoded data if available
                const picTimingDecoded = (timecodeData && timecodeData.type === 'pic_timing') ? timecodeData.picTiming : null;
                seiParsed = parsePicTiming(payload.data, picTimingDecoded);
                break;
            }
            
            if (seiParsed) {
              output.write(`        Parsed:\n`);
              Object.entries(seiParsed).forEach(([key, value]) => {
                output.write(`          ${key}: ${value}\n`);
              });
            }
            
            if (payload.size > 0 && payload.size <= 32) {
              output.write(`        Data: ${formatHex(payload.data)}\n`);
            } else if (payload.size > 32) {
              output.write(`        Data (first 32 bytes): ${formatHex(payload.data, 32)}\n`);
            }
          });
        }
      }
      output.write('\n');
    });

    output.write('\n');
    frameIndex++;
  }
} else {
  for (let frame = startFrame; frame <= endFrame; frame++) {
    const sample = parser.getSampleData(frame);
    if (!sample) break;

    const sampleData = sample.data;
    const timing = sample.timing;

    const nalUnits = parser.extractNALUnits(sampleData);
    
    // Try to extract embedded timecode from SEI pic_timing
    let embeddedTimecode = null;
    let timecodeData = null;
    for (const nal of nalUnits) {
      if (nal.type === 6) {
        timecodeData = parser.parseSEITimecode(nal.data);
        if (timecodeData && timecodeData.type === 'pic_timing') {
          embeddedTimecode = timecodeData.timecode;
          break;
        }
      }
    }

    // Calculate timecode from timing info if available
    let actualFrameNumber = frame;
    let timestampSeconds = 0;
    
    if (timing) {
      timestampSeconds = timing.dts / timing.timescale;
      actualFrameNumber = Math.round(timestampSeconds * fps);
    }

    // Use embedded timecode if available, otherwise calculate from PTS/DTS
    let timecode;
    if (embeddedTimecode) {
      timecode = embeddedTimecode;
    } else {
      const framesPerHour = Math.round(fps) * 3600;
      const framesPerMinute = Math.round(fps) * 60;
      const hours = Math.floor(actualFrameNumber / framesPerHour);
      const minutes = Math.floor((actualFrameNumber % framesPerHour) / framesPerMinute);
      const seconds = Math.floor((actualFrameNumber % framesPerMinute) / Math.round(fps));
      const frames = actualFrameNumber % Math.round(fps);
      timecode = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}:${String(frames).padStart(2, '0')}`;
    }

    output.write(`Frame ${frame}\n`);
    output.write(`${'-'.repeat(80)}\n`);
    if (timing) {
      output.write(`PTS: ${timing.pts} (${(timing.pts / timing.timescale).toFixed(6)}s)\n`);
      output.write(`DTS: ${timing.dts} (${(timing.dts / timing.timescale).toFixed(6)}s)\n`);
      output.write(`Duration: ${timing.duration} (${(timing.duration / timing.timescale).toFixed(6)}s)\n`);
      output.write(`Timescale: ${timing.timescale}\n`);
    }
    output.write(`Timecode: ${timecode}\n`);
    output.write(`Sample Size: ${sampleData.length} bytes\n`);
    output.write(`NAL Units: ${nalUnits.length}\n\n`);

    nalUnits.forEach((nal, idx) => {
      output.write(`  NAL Unit ${idx + 1}:\n`);
      output.write(`    Type: ${nal.type} (${nalTypeNames[nal.type] || 'Unknown'})\n`);
      output.write(`    Size: ${nal.data.length} bytes\n`);
      
      // Parse and show readable values
      let parsed = null;
      switch (nal.type) {
        case 7: parsed = parseSPS(nal.data); break;
        case 8: parsed = parsePPS(nal.data); break;
        case 9: parsed = parseAUD(nal.data); break;
      }
      
      if (parsed) {
        output.write(`    Parsed:\n`);
        Object.entries(parsed).forEach(([key, value]) => {
          output.write(`      ${key}: ${value}\n`);
        });
      }
      
      // Show hex for small NAL units
      if (nal.data.length <= 64 && nal.type !== 5 && nal.type !== 1) {
        output.write(`    Data: ${formatHex(nal.data, 64)}\n`);
      } else if (nal.data.length > 64 && nal.data.length < 1000) {
        output.write(`    Data (first 32 bytes): ${formatHex(nal.data, 32)}\n`);
      }
      
      if (nal.type === 6) {
        const seiPayloads = parseSEIPayloads(nal.data);
        if (seiPayloads.length > 0) {
          output.write(`    SEI Payloads:\n`);
          seiPayloads.forEach((payload) => {
            output.write(`      - Type ${payload.type} (${payload.typeName}), Size: ${payload.size} bytes\n`);
            
            // Parse SEI payload
            let seiParsed = null;
            switch (payload.type) {
              case 0: seiParsed = parseBufferingPeriod(payload.data); break;
              case 1: 
                // For pic_timing, use decoded data if available
                const picTimingDecoded = (timecodeData && timecodeData.type === 'pic_timing') ? timecodeData.picTiming : null;
                seiParsed = parsePicTiming(payload.data, picTimingDecoded);
                break;
            }
            
            if (seiParsed) {
              output.write(`        Parsed:\n`);
              Object.entries(seiParsed).forEach(([key, value]) => {
                output.write(`          ${key}: ${value}\n`);
              });
            }
            
            if (payload.size > 0 && payload.size <= 32) {
              output.write(`        Data: ${formatHex(payload.data)}\n`);
            } else if (payload.size > 32) {
              output.write(`        Data (first 32 bytes): ${formatHex(payload.data, 32)}\n`);
            }
          });
        }
      }
      output.write('\n');
    });

    output.write('\n');
  }
}

output.write(`${'='.repeat(80)}\n`);
output.write(`Analysis complete. Total frames processed: ${endFrame - startFrame + 1}\n`);

output.end();
parser.close();

console.log(`Frame structure written to: ${outputFile}`);
