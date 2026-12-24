# Models

## selfie_multiclass_256x256.tflite

Google's MediaPipe multiclass selfie segmenter, used by the photo cut-out (`web/js/cutout.js`). It runs in the
browser. Photos are not sent anywhere to be cut out.

- **Source:** https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite
- **SHA-256:** `c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0`
- **Licence:** Apache License, Version 2.0, as stated in Google's model card ("Model Card Multiclass Segmentation",
  May 2023, by Adel Ahmadyan, Google).
- **Classes:** background, hair, body skin, face skin, clothes, and others (accessories). The cut-out keeps
  everything except background.
- **Out of scope, per the model card:** surveillance, identity recognition, life-critical decisions, and uses that
  need pixel-perfect masks. CreateNova uses it only to separate a creator from the background of their own photo.

The runtime that loads it, `@mediapipe/tasks-vision`, is also Apache-2.0. It is served from `node_modules` at
`/vendor/mediapipe`.
