# Self-Hosted Client AI Upscaling Model Notice

This directory contains self-hosted, offline-first ONNX weights bundled for Paper Room (纸间) Track C Pure 3A client-side WebGPU Tile Super-Resolution ([ADR 0042](../../../docs/adr/0042-reader-clarity-enhancement-and-ai-upscaling.md)).

## `2x_ModernSpanimationV1.onnx`

- **Model**: `2x_ModernSpanimationV1` (extracted from official `ONNX/2x_ModernSpanimationV1_fp16_op17.onnx`)
- **Author**: TNTwise (`tntwise`)
- **Architecture**: SPAN (`64nf`, 2× scale, fused Conv3XC, pure Conv2d + SiLU + Add + DepthToSpace, ONNX Opset 17)
- **License**: **MIT License** (compatible with this repository's `AGPL-3.0-or-later`)
- **Upstream Sources**:
  - OpenModelDB: <https://openmodeldb.info/models/2x-ModernSpanimationV1>
  - Official GitHub Release: <https://github.com/TNTwise/Models/releases/download/2x_ModernSpanimationV1/ONNX.zip>
- **Exact File Size**: `1,465,825` bytes (`1.40 MiB`, well within the `<= 4 MB` budget)
- **SHA-256**: `292a5c2781df34b1fbbd4f4087001765c6ca3bd97c11917b2b39065a946f2a67`
- **Metadata Patch Note**: Upstream `2x_ModernSpanimationV1_fp16_op17.onnx` (SHA-256 `55e774fcb080296dcf3c8a93f315397ce96b6fce3b2c66818e302f2d94019e9c`) reused identical symbolic `dim_param` strings `('height', 'width')` on both `input` (`256×256`) and 2× `output` (`512×512`), causing ONNX Runtime WebGPU EP's static buffer-reuse planner to crash with `Shape mismatch attempting to re-use buffer. {1,256,256,3} != {1,512,512,3}`. Only the graph output tensor's symbolic `dim_param` metadata was renamed to `('out_height', 'out_width')` (+8 bytes; all weights and graph ops are bit-for-bit unchanged).
- **Verified Tensor I/O Contract** (inspected with `onnxruntime` CPU EP & live Chromium WebGPU FP16 EP):
  - **Input**: `input` — `tensor(float16)`, shape `['batch_size', 3, 'height', 'width']` (NCHW, RGB normalized `[0, 1]`; executed in static `[1, 3, 256, 256]` tiles)
  - **Output**: `output` — `tensor(float16)`, shape `['batch_size', 3, 'out_height', 'out_width']` (NCHW `[1, 3, 512, 512]` for 256×256 input, RGB `[0, 1]`)
- **Smoke-Test Verification**: Synthetic 256×256 B&W manga text + 4×4 halftone crop produced `0 NaN / 0 Inf`, `[0.0, 1.0]` range, preserved white paper (`mean=0.986`) and halftone contrast (`std=0.231` vs input `0.268`).
