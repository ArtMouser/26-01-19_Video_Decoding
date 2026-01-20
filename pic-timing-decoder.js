/**
 * Decodes H.264 pic_timing SEI messages to extract embedded timecode
 */

class BitReader {
  constructor(buffer) {
    this.buffer = buffer;
    this.bytePos = 0;
    this.bitPos = 0;
  }

  readBits(n) {
    let value = 0;
    for (let i = 0; i < n; i++) {
      if (this.bytePos >= this.buffer.length) {
        throw new Error('BitReader: Buffer overflow');
      }
      const bit = (this.buffer[this.bytePos] >> (7 - this.bitPos)) & 1;
      value = (value << 1) | bit;
      this.bitPos++;
      if (this.bitPos === 8) {
        this.bitPos = 0;
        this.bytePos++;
      }
    }
    return value;
  }

  readUE() {
    // Read unsigned Exp-Golomb coded value
    let leadingZeros = 0;
    while (this.readBits(1) === 0) {
      leadingZeros++;
      if (leadingZeros > 32) throw new Error('Invalid Exp-Golomb code');
    }
    if (leadingZeros === 0) return 0;
    return (1 << leadingZeros) - 1 + this.readBits(leadingZeros);
  }

  readSE() {
    // Read signed Exp-Golomb coded value
    const value = this.readUE();
    return value % 2 === 0 ? -(value >> 1) : (value + 1) >> 1;
  }

  skipBits(n) {
    this.readBits(n);
  }

  align() {
    if (this.bitPos !== 0) {
      this.bitPos = 0;
      this.bytePos++;
    }
  }
}

/**
 * Parse SPS to extract VUI and HRD parameters needed for pic_timing
 */
export function parseSPS(spsData) {
  const reader = new BitReader(spsData);
  
  // Skip NAL header byte
  reader.skipBits(8);
  
  const result = {
    profile_idc: reader.readBits(8),
    constraint_flags: reader.readBits(8),
    level_idc: reader.readBits(8),
    seq_parameter_set_id: reader.readUE(),
  };

  // Parse profile-specific data for High profiles
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134].includes(result.profile_idc)) {
    result.chroma_format_idc = reader.readUE();
    if (result.chroma_format_idc === 3) {
      result.separate_colour_plane_flag = reader.readBits(1);
    }
    result.bit_depth_luma = reader.readUE() + 8;
    result.bit_depth_chroma = reader.readUE() + 8;
    reader.skipBits(1); // qpprime_y_zero_transform_bypass_flag
    
    const seq_scaling_matrix_present_flag = reader.readBits(1);
    if (seq_scaling_matrix_present_flag) {
      const count = result.chroma_format_idc !== 3 ? 8 : 12;
      for (let i = 0; i < count; i++) {
        const seq_scaling_list_present_flag = reader.readBits(1);
        if (seq_scaling_list_present_flag) {
          const size = i < 6 ? 16 : 64;
          let lastScale = 8, nextScale = 8;
          for (let j = 0; j < size; j++) {
            if (nextScale !== 0) {
              const delta_scale = reader.readSE();
              nextScale = (lastScale + delta_scale + 256) % 256;
            }
            lastScale = nextScale === 0 ? lastScale : nextScale;
          }
        }
      }
    }
  }

  result.log2_max_frame_num = reader.readUE() + 4;
  result.pic_order_cnt_type = reader.readUE();
  
  if (result.pic_order_cnt_type === 0) {
    result.log2_max_pic_order_cnt_lsb = reader.readUE() + 4;
  } else if (result.pic_order_cnt_type === 1) {
    reader.skipBits(1); // delta_pic_order_always_zero_flag
    reader.readSE(); // offset_for_non_ref_pic
    reader.readSE(); // offset_for_top_to_bottom_field
    const num_ref_frames_in_pic_order_cnt_cycle = reader.readUE();
    for (let i = 0; i < num_ref_frames_in_pic_order_cnt_cycle; i++) {
      reader.readSE(); // offset_for_ref_frame[i]
    }
  }

  result.max_num_ref_frames = reader.readUE();
  result.gaps_in_frame_num_value_allowed_flag = reader.readBits(1);
  result.pic_width_in_mbs = reader.readUE() + 1;
  result.pic_height_in_map_units = reader.readUE() + 1;
  result.frame_mbs_only_flag = reader.readBits(1);
  
  if (!result.frame_mbs_only_flag) {
    reader.skipBits(1); // mb_adaptive_frame_field_flag
  }

  reader.skipBits(1); // direct_8x8_inference_flag

  const frame_cropping_flag = reader.readBits(1);
  if (frame_cropping_flag) {
    reader.readUE(); // frame_crop_left_offset
    reader.readUE(); // frame_crop_right_offset
    reader.readUE(); // frame_crop_top_offset
    reader.readUE(); // frame_crop_bottom_offset
  }

  // VUI parameters
  const vui_parameters_present_flag = reader.readBits(1);
  if (!vui_parameters_present_flag) {
    return result; // No VUI, can't decode pic_timing
  }

  result.vui = {};

  const aspect_ratio_info_present_flag = reader.readBits(1);
  if (aspect_ratio_info_present_flag) {
    const aspect_ratio_idc = reader.readBits(8);
    if (aspect_ratio_idc === 255) { // Extended_SAR
      reader.skipBits(16); // sar_width
      reader.skipBits(16); // sar_height
    }
  }

  const overscan_info_present_flag = reader.readBits(1);
  if (overscan_info_present_flag) {
    reader.skipBits(1); // overscan_appropriate_flag
  }

  const video_signal_type_present_flag = reader.readBits(1);
  if (video_signal_type_present_flag) {
    reader.skipBits(3); // video_format
    reader.skipBits(1); // video_full_range_flag
    const colour_description_present_flag = reader.readBits(1);
    if (colour_description_present_flag) {
      reader.skipBits(8); // colour_primaries
      reader.skipBits(8); // transfer_characteristics
      reader.skipBits(8); // matrix_coefficients
    }
  }

  const chroma_loc_info_present_flag = reader.readBits(1);
  if (chroma_loc_info_present_flag) {
    reader.readUE(); // chroma_sample_loc_type_top_field
    reader.readUE(); // chroma_sample_loc_type_bottom_field
  }

  // Timing info
  const timing_info_present_flag = reader.readBits(1);
  if (timing_info_present_flag) {
    result.vui.num_units_in_tick = reader.readBits(32);
    result.vui.time_scale = reader.readBits(32);
    result.vui.fixed_frame_rate_flag = reader.readBits(1);
  }

  // NAL HRD parameters
  const nal_hrd_parameters_present_flag = reader.readBits(1);
  if (nal_hrd_parameters_present_flag) {
    result.vui.nal_hrd = parseHRD(reader);
  }

  // VCL HRD parameters
  const vcl_hrd_parameters_present_flag = reader.readBits(1);
  if (vcl_hrd_parameters_present_flag) {
    result.vui.vcl_hrd = parseHRD(reader);
  }

  if (nal_hrd_parameters_present_flag || vcl_hrd_parameters_present_flag) {
    result.vui.low_delay_hrd_flag = reader.readBits(1);
  }

  result.vui.pic_struct_present_flag = reader.readBits(1);

  return result;
}

function parseHRD(reader) {
  const hrd = {};
  hrd.cpb_cnt = reader.readUE() + 1;
  hrd.bit_rate_scale = reader.readBits(4);
  hrd.cpb_size_scale = reader.readBits(4);

  for (let i = 0; i < hrd.cpb_cnt; i++) {
    reader.readUE(); // bit_rate_value_minus1[i]
    reader.readUE(); // cpb_size_value_minus1[i]
    reader.skipBits(1); // cbr_flag[i]
  }

  hrd.initial_cpb_removal_delay_length = reader.readBits(5) + 1;
  hrd.cpb_removal_delay_length = reader.readBits(5) + 1;
  hrd.dpb_output_delay_length = reader.readBits(5) + 1;
  hrd.time_offset_length = reader.readBits(5);

  return hrd;
}

/**
 * Decode pic_timing SEI payload to extract timecode
 */
export function decodePicTiming(payloadData, spsParams) {
  const reader = new BitReader(payloadData);
  const result = {};

  // Check if we have HRD parameters
  const hrd = spsParams.vui?.nal_hrd || spsParams.vui?.vcl_hrd;
  
  if (hrd) {
    // Read cpb_removal_delay
    result.cpb_removal_delay = reader.readBits(hrd.cpb_removal_delay_length);
    
    // Read dpb_output_delay
    result.dpb_output_delay = reader.readBits(hrd.dpb_output_delay_length);
  }

  // Check if pic_struct is present
  if (spsParams.vui?.pic_struct_present_flag) {
    result.pic_struct = reader.readBits(4);
    
    // Determine number of clock timestamps based on pic_struct
    const numClockTS = getNumClockTS(result.pic_struct);
    result.clock_timestamps = [];

    for (let i = 0; i < numClockTS; i++) {
      const clock_timestamp_flag = reader.readBits(1);
      
      if (clock_timestamp_flag) {
        const ct = {};
        ct.ct_type = reader.readBits(2);
        ct.nuit_field_based_flag = reader.readBits(1);
        ct.counting_type = reader.readBits(5);
        ct.full_timestamp_flag = reader.readBits(1);
        ct.discontinuity_flag = reader.readBits(1);
        ct.cnt_dropped_flag = reader.readBits(1);
        ct.n_frames = reader.readBits(8);

        if (ct.full_timestamp_flag) {
          // Full timestamp present
          ct.seconds_value = reader.readBits(6);
          ct.minutes_value = reader.readBits(6);
          ct.hours_value = reader.readBits(5);
        } else {
          // Conditional timestamp fields
          const seconds_flag = reader.readBits(1);
          if (seconds_flag) {
            ct.seconds_value = reader.readBits(6);
            const minutes_flag = reader.readBits(1);
            if (minutes_flag) {
              ct.minutes_value = reader.readBits(6);
              const hours_flag = reader.readBits(1);
              if (hours_flag) {
                ct.hours_value = reader.readBits(5);
              }
            }
          }
        }

        // Read time_offset if present
        if (hrd && hrd.time_offset_length > 0) {
          ct.time_offset = reader.readBits(hrd.time_offset_length);
        }

        result.clock_timestamps.push(ct);
      } else {
        result.clock_timestamps.push(null);
      }
    }
  }

  return result;
}

function getNumClockTS(pic_struct) {
  // Map pic_struct to number of clock timestamps
  const map = [1, 1, 1, 2, 2, 3, 3, 2, 3];
  return pic_struct < map.length ? map[pic_struct] : 1;
}

/**
 * Extract timecode string from decoded pic_timing
 */
export function getTimecodeFromPicTiming(picTiming) {
  if (!picTiming.clock_timestamps || picTiming.clock_timestamps.length === 0) {
    return null;
  }

  const ct = picTiming.clock_timestamps[0];
  if (!ct) return null;

  const hours = ct.hours_value ?? 0;
  const minutes = ct.minutes_value ?? 0;
  const seconds = ct.seconds_value ?? 0;
  const frames = ct.n_frames ?? 0;

  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}:${String(frames).padStart(2, '0')}`;
}

/**
 * Get FPS from SPS parameters
 */
export function getFPSFromSPS(spsParams) {
  if (spsParams.vui?.num_units_in_tick && spsParams.vui?.time_scale) {
    return spsParams.vui.time_scale / (2 * spsParams.vui.num_units_in_tick);
  }
  return null;
}

