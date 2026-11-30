# Sites runtime and prompt settings test intent

- Configure independent provider orders and credentials in Settings. Save only preferences and map guidance to browser storage.
- Apply the same ordered map routes and prompt guidance to recordings, meetings and audio imports. Try the next consented route only after a definitive refusal or before dispatch.
- Reuse live Soniox and batch OpenAI transcription. Keep the original audio and confirmed text when a request fails, and never resend audio after an uncertain outcome.
- Verify the existing backend settings and prompt-library routes retain their behavior.
- Live recording provider (added 2026-11-29). A visitor with nothing saved gets the default order (amended 2026-11-30: the M5 first on the tailnet, Soniox alone elsewhere; `sites-tailnet-default.md`); a chosen order is used as saved. Turning the M5 on puts it first, and any other provider joins at the end. Live recording uses the first enabled provider that can transcribe live (the M5 or Soniox, never a file-only provider); only the M5 hands over to Soniox, and a closed Soniox is skipped. Settings states this for the order shown, from the same function the recording page uses. An order changed in another tab reaches open pages without a reload.
