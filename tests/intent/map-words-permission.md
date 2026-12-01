# Test intent: the words of a conversation go to a map provider only after a yes

Written 2026-12-01 (docs/adr/2026-10-03-recording-map-client.md, amendment of that day). Before, an order of map
providers that all used the visitor's own keys counted as permission: the words went out by themselves, every 25 s.

- Nothing is sent to a map provider before a person has said yes to its recipients, whoever's keys are used. A saved key is
  not a yes.
- Own keys only: the recording dialog asks, apart from the recording promise and unticked, whether maps may be made while
  recording, and names the recipients, how often and how many times. Starting without the tick is a no. It is optional:
  recording and transcription do not depend on it.
- It is asked once for a set of recipients, in this browser. A yes starts maps by themselves in later recordings (and in
  meetings and audio imports, which have no such dialog); a no does not, and is not asked again.
- It is asked again when the set of recipients changes: another provider, one more, one fewer, or another model provider
  behind OpenRouter. Another model or order of the same recipients is not a change.
- A change of the recipients in the middle of a recording stops the maps until a person says yes to the new ones.
- The box under AI map shows the answer while a recording, meeting or audio import runs, and ticking or unticking it then is
  an answer too. Unticking withdraws a remembered yes at any time (paused, finished), also while a map is being made: that
  request is cancelled and nothing more is sent. A tick that is about one request only (a pause, an import, a finished recording) is not remembered,
  starts nothing by itself afterwards, and is never made beforehand by a remembered yes.
- While the setup check has failed or not answered, nothing is sent, but the box still shows a yes and it can be withdrawn:
  otherwise the words would go out when setup comes back. A tick from a pause is gone when the recording goes on.
- What was answered, for the recipients a recording began with, binds it from Start on, also before its first words: a yes given in another tab, or an older yes to recipients that come in
  later, does not start it. A no given in another tab stops it, also an update
  that is due, and a later yes there does not bring it back.
- A finished meeting that is opened again is not live before its first answer arrives, so nothing starts by itself.
- When only this question is open, the dialog asks only it. Cancel answers nothing and records nothing. What is
  remembered is what was shown, even if keys change while it is open.
- Audio only: not asked, because there are no words. An order with a Site key: not asked, and the box is ticked by hand
  each time, as before.
- The dialog names the model provider behind OpenRouter, and says that the answer counts for later recordings, meetings and
  audio imports. The panel, the Privacy page and the Site README say the same.
- Not covered: the live checks (contradictions, assumptions, facts). Switching one on can send the transcript and the claims to
  the own-key providers without naming them. The Privacy page and the README say so; asking there is a change of its own.
- Another wording version or an unreadable entry is no answer. Where it cannot be read or
  written the answer holds for the page.
