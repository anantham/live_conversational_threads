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
- The box under AI map shows the answer, and ticking or unticking it while words are still coming in is an answer too.
  Unticking stops at once. A tick that is about one request only (an import, a finished recording) is not remembered.
- When only this question is open, the dialog asks only it. Cancel answers nothing and records nothing. What is
  remembered is what was shown, even if keys change while it is open.
- Audio only: not asked, because there are no words. An order with a Site key: not asked, and the box is ticked by hand
  each time, as before.
- The dialog, the panel, the Privacy page and the Site README say this and nothing else.
- Another wording version or an unreadable entry is no answer. With storage blocked the answer holds for the page.
