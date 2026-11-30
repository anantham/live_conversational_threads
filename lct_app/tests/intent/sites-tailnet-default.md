# Test intent: the M5 is the default on the tailnet

Written 2026-11-30 (docs/adr/2026-11-30-m5-first-on-the-tailnet.md).

- With no chosen order, a device the M5 server answers uses the M5 and then the saved order, for recordings and file
  imports. Any other device uses the saved order, Soniox alone when nothing was saved, and the recording page does not mention the M5 there. Files never go to Soniox (`tests/intent/cloud-audio-import.md`): the import page uses this order without it, and the M5 when that leaves nothing, also where the M5 does not answer.
- A saved order with Soniox first and without the "chosen" mark is not a choice; it keeps its other engines. An order
  with another engine first is, and so is any order saved after this change (the M5 switched off, Soniox first). A chosen order is never replaced, and nothing is asked.
- What the default resolves to is never saved, whatever else is saved.
- The question is one GET without a key, cookies or a body, sent from a Worker and never by the page. Only a
  healthy speech server's reply counts. It is asked about the address the M5 would be used at, and an answer
  about one address is not applied to another.
- Turning Tailscale on needs no reload: Start asks again, and so do returning to the page and a network change.
  Start's wait is bounded, and pressing it twice changes nothing.
- A recording goes only where its dialog said, whatever the server answers afterwards. Agreement to one
  provider is not agreement to the other. A changed order clears the import page's tick.
- Settings says why the order is what it is, keeps the M5 off once switched off, keeps the address field on
  screen when the address is changed, and gives the default back on request.
