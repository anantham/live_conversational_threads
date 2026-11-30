# Live tags on the recording page (2026-11-30)

Owner: "is there no way to close pins?" and "can we have the click tags all collapsed so its not blocking".

- The tags (Contradictions, Assumptions, Fact-check, Pin, the pin list) are one small "Checks" button in the transcript's header.
  Nothing covers the map, its title or its controls until the button is pressed; the tags then open above the header, or below it
  when the transcript fills the screen. The button stays when the transcript is minimized. Closing it closes the pin list too.
  Nothing is stored on the device: each visit starts collapsed.
- While collapsed the button shows which checks are on, whether one is running, how many findings there are and how many pins.
  Alt+P still pins. An error is always shown, collapsed or not.
- Each pin has its own remove button. Removing takes the pin off the list and its mark off the transcript. Focus moves to the
  next pin, or to the button after the last.
- A pin shows its speaker as the transcript does, also when they are named after the pin was made; never "segment-67:1".

Tests: `lct_app/src/components/recording/LiveChecksBar.test.jsx`, `lct_app/src/pages/SitesNewConversation.liveChecks.test.jsx`.
Written exception: what covers what is layout, which jsdom cannot evaluate. Checked in a browser at 1024 and 375 px wide, with the
transcript open, minimized and full screen.
