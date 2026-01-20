# Video Frame Structure Analyzer

Extracts frame data and timecode from MP4/H.264 and MPEG-TS video files.

## Features

- **Direct parsing** - No ffmpeg dependency, parses MP4 and TS containers directly
- **Embedded timecode extraction** - Decodes H.264 pic_timing SEI messages to extract embedded timecode
- **Accurate timestamps** - Extracts PTS/DTS from container metadata
- **Detailed frame analysis** - Shows NAL units, SEI messages, and parsed values
- **Timecode calculation** - Uses embedded timecode when available, falls back to PTS/DTS calculation
- **Video metadata** - Displays FPS, duration, total frames

## Usage

```bash
node index.js <videoPath> [startFrame] [endFrame] [outputFile]
```

### Arguments

- `videoPath`: Path to video file (MP4 or TS)
- `startFrame`: Starting frame number (default: 0)
- `endFrame`: Ending frame number (default: 100)
- `outputFile`: Output text file (default: frame_structure.txt)

### Examples

```bash
# Analyze first 100 frames of MP4
node index.js ./Videos/original_1h.mp4

# Custom range with specific output file
node index.js ./Videos/original_1h.mp4 0 300 analysis.txt

# Analyze TS segment
node index.js ./Videos/segment_00005.ts 0 100 ts_analysis.txt
```

## Output Format

The output file contains:

### Header Section
- Video path and format (MP4/TS)
- Frame rate (FPS)
- Total frames and duration
- Frame range analyzed

### Per-Frame Data
- Frame number and timecode
- PTS/DTS timestamps
- NAL units with types and sizes
- Parsed NAL unit values:
  - **SPS**: Profile (High, Main, etc.) and Level (4.2, 5.1, etc.)
  - **PPS**: Picture Parameter Set info
  - **AUD**: Primary picture type (I, P, B frames)
  - **SEI**: 
    - Buffering period (HRD parameters)
    - Picture timing (embedded timecode with hours, minutes, seconds, frames)
    - CPB/DPB delays and pic_struct
- Hex data for smaller NAL units

### Example Output

```
Video Frame Structure Analysis
================================================================================
Video: ./Videos/original_1h.mp4
Format: MP4 Container
Frame Rate: 59.94 fps
Total Frames: 215771
Duration: 3599.80s (0:59:59)
Frame Range: 0 - 300
================================================================================

Frame 0
--------------------------------------------------------------------------------
PTS: 1501 (0.016678s)
DTS: 0 (0.000000s)
Duration: 1501 (0.016678s)
Timescale: 90000
Timecode: 00:00:00:00
Sample Size: 78207 bytes
NAL Units: 5

  NAL Unit 1:
    Type: 9 (Access Unit Delimiter)
    Size: 2 bytes
    Parsed:
      primaryPicType: 0
      description: I
    Data: 09 10

  NAL Unit 2:
    Type: 7 (SPS)
    Size: 41 bytes
    Parsed:
      profile: High
      level: 4.2
      profileIdc: 100
      levelIdc: 42
    Data: 67 64 00 2A AC 2C A5 01 E0 08 9F 97 ...
```

## Supported Formats

- **MP4** (.mp4) - MPEG-4 container with H.264 video
- **TS** (.ts) - MPEG Transport Stream with H.264 video

## Technical Details

### MP4 Parsing
- Extracts timing from `stts` (sample timing) and `ctts` (composition time) boxes
- Reads timescale from `mdhd` (media header)
- Parses sample data from `stco` (chunk offset) and `stsz` (sample size)

### TS Parsing
- Demuxes MPEG-TS packets (188 bytes)
- Extracts PTS/DTS from PES headers (33-bit timestamps in 90kHz units)
- Identifies video PID and filters video stream

### NAL Unit Parsing
- Supports H.264/AVC NAL units
- Decodes SPS, PPS, SEI, AUD, and slice headers
- Extracts and parses SEI payloads

### Timecode Extraction
- Parses SPS (Sequence Parameter Set) to extract VUI and HRD parameters
- Decodes pic_timing SEI messages (Type 1) with bit-level precision
- Extracts embedded timecode from clock_timestamp structure:
  - `hours_value` (5 bits)
  - `minutes_value` (6 bits)
  - `seconds_value` (6 bits)
  - `n_frames` (8 bits) - frame count within second
- Supports both full timestamp and conditional timestamp modes
- Falls back to PTS/DTS-based calculation when embedded timecode is not present

## Project Structure

```
.
├── index.js              - Main script
├── mp4-parser.js         - MP4 container parser
├── ts-parser.js          - MPEG-TS stream parser
├── pic-timing-decoder.js - H.264 pic_timing SEI decoder
├── package.json          - Node.js configuration
├── README.md             - Documentation
└── Videos/               - Video files
```

