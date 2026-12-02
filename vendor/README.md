# vendor

手部识别用的第三方文件，原样取自 Google 的 MediaPipe，按 Apache License 2.0 分发：
https://www.apache.org/licenses/LICENSE-2.0

- `vision_bundle.mjs`、`wasm/` — npm 包 `@mediapipe/tasks-vision` 1.2.3
  https://www.npmjs.com/package/@mediapipe/tasks-vision
- `hand_landmarker.task` — MediaPipe Hand Landmarker 模型（float16，版本 1）
  https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker
- `face_landmarker.task` — MediaPipe Face Landmarker 模型（float16，版本 1），只用来驱动卡通头像
  https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker
