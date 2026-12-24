# Pending held-out sets (v1.1)

Five fresh sets waiting for their labels: re-caulking a bathtub, freezing your credit, fresh pasta by hand, a
laptop SSD upgrade and the beginner Rubik's cube method, 15 cases each.

A separate agent wrote them. It saw only the labelling guide and the file format: not the checker, not the earlier
sets, not their misses. The checker has not been run on them, and won't be until the labels are committed.

This round, a person labels them, not a second agent:

1. Open `labelling-sheet.html` in a browser (`npm run eval:sheet` rebuilds it). It shows each transcript beside its
   copy, the labelling guide, and the choices. Answers save in the browser as you go.
2. Don't open `second-labels.json` until you've finished. It holds the writer's own labels, which become the second
   labels the agreement is measured against.
3. When every case is done, click **Download labels**, then run `npm run eval:import -- createnova-labels.json`.
   Your labels become the scored ones. The writer's become the second labels, and any case where the two differ
   is marked `disputed` and left out. The v1.0 held-out sets become dev.
4. Commit that, then run the checker on the new sets once.
