# Pictures for Find the Face

One file per character. Its name is `art` in `games/findface/cast.json`, for
example `ada.webp`. PNG, WebP and JPEG work.

- Put the file here and reload the app. No code changes, and nothing else to list.
- A character without a file is drawn as a placeholder: name, hair colour at the
  top, clothes colour at the bottom, emoji for the rest.
- The tile is square on a tall phone (about 95 × 95 dp) and wider than high on a
  small one, and the name is written over its lowest part. Draw it square, 400 × 400
  px is enough. The picture is cropped to fill the tile, so keep the face in the
  middle and nothing that matters near the top and bottom edges.
- The picture must show exactly the traits in `cast.json`. The answers come from
  there, not from the picture.
- Changing traits is a change of the rules: see the last test of "the cast" in
  `games/findface/__tests__/cast.test.ts`.
- Draw our own people. Nothing from the commercial game, neither faces nor names.
