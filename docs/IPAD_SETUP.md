# Record on iPad and share a copy with TalkMap

**Availability** · These instructions cover [draft #344](https://github.com/anantham/live_conversational_threads/pull/344).
Check the build before pairing. If **M5 Tailscale Bridge** is missing, the page may
still be running the earlier release. The draft’s Vercel preview was refused by
the Mac on 17 December. Use a build with an authorized origin. Never paste a token
into an unfamiliar preview or relax the origin rules to test it.

## Will a Calendar meeting name my recording?

**Web and iPad recordings have no automatic calendar lookup in this draft.**
Signing in with Google or saving the bridge token does not connect Calendar.
An imported notes file can contain an event link. That does not look up meetings.
Exporting an iPad recording does not run the Mac’s calendar picker. To use a
meeting name on a shared copy, rename it in Browse after export. Everyone with
library access can see that title.

**For a recording made in TalkMap on the Mac**, the Mac can suggest indexed
events active when recording began. A 10:00–10:30 event can appear for a 10:05
start. Starting at 09:59 and recording past 10:00 misses that event.

1. In Indra’s Net, open **Settings → Integrations → Google**. Check existing
   permissions first. If needed, use **Connect Google** or **Manage permissions**.
   Review the entire grant. The existing Calendar option requests event read
   and write access. Calendar list alone cannot read event details. The sync
   runs with Meet ingestion and needs a working Google connection and an indexed
   calendar. Avoid adding broad permissions just to name a recording.
2. In Mac TalkMap Settings, enable **Use Indra’s Net conversation context**.
   Enter its HTTPS tailnet URL and **Indra's Net API Credential**. Keep that
   credential separate from the TalkMap bridge token. Save.
3. Open the clock icon by **Transcript**. Under **Conversation Context**, select
   **Link** beside the right title. The panel shows up to five candidates.
   Linking can replace a default title, preserves a manual rename and searches
   previous conversations using the title. Check **Wrap Up → Conversation Title**
   for suggestions. Attendees can help with provisional speaker matching and
   approved spellings. An invitation alone does not establish attendance.
4. If no event appears, check start time, calendar coverage and sync freshness.
   “Unavailable” points to a connection or access issue. An empty result only
   describes the indexed search. The app does not promise to use the event
   description as a map prompt.

The Mac path above is based on TalkMap source `078f2f5` and Indra’s Net
source `f5abf9c1`. Verify the installed app and sync separately. A future
web title picker could reuse indexed events through a separately authorized
bridge operation. Direct Google access would require an additional OAuth grant.
Google’s [event read-only scope](https://developers.google.com/workspace/calendar/api/auth)
would suffice for a read-only lookup. Neither web path exists in this draft.

## Pair a trusted iPad

1. Keep the Mac awake with TalkMap running. Connect both devices to the same
   authorized tailnet. On the Mac, check **Settings → Local Pull Bridge (for
   LCT Site & Tailscale Web)**. The standard setup uses the local bridge on
   port 8789 and Tailscale Serve on HTTPS port 5449. The Mac operator can check
   the existing mapping with `tailscale serve status`.
2. Use **Copy** for an existing **Tailscale / Web Bridge Token**. Only if
   setting up a new token, choose **Generate → Copy → Save** on the Mac.
   Replacing a token disconnects other clients using the old one. Transfer it
   privately. Keep it out of URLs, screenshots, chat and issue reports.
3. In Safari on the authorized Site, open **Settings → M5 Tailscale Bridge**.
   Verify the displayed HTTPS host and port with the Mac owner. Use just
   the origin, without a path. The iPad’s loopback address points to the iPad.
   The saved token is bound to one address and port. Re-enter it for older
   pairings without this binding. Saving a new token replaces the old pairing. Signing out of
   the Site leaves the token in place. Paste the correct token into **M5 Bridge
   token**, select **Save token**, then **Test M5 connection**. Testing also
   saves the displayed address used by export.
4. Look for **M5 Connected**. Check the model list and speech engines separately.
   In **Browse**, look for **M5 Library · Tailscale**. The list can load
   automatically once paired. Use **Refresh M5** to check again.

## Verify with a short invented recording

- Start in audio-only mode. Say “first marker”, pause, resume, say “last marker”
  and stop. Stay in the foreground. The page requests a screen wake lock when
  supported. Keep an eye on the recording indicator if you switch apps.
- Confirm Stop alone created no shared copy. Keep a local download before
  leaving the page, particularly in Ephemeral mode.
- In **More options → Files & export**, read the contents and destination on
  **Send**. Send only if everyone with library access may open that copy.
  Refresh Browse and open it. Play both markers. Check duration and the join.
  A visible map is insufficient evidence of successful audio transfer.
- For speech, select M5 live transcription and **M5 live speech language →
  Malayalam / Manglish**. Verify words and the named destination. Recheck them
  after a reload before continuing with real material. For local map generation,
  choose only **M5 Ollama** in the map order. Speech fallback is a separate choice.
  A mixed order can advance after an explicit access, model or rate-limit
  refusal. A lost reply stops the sequence.
- Downloads remain available if either the recording details or the complete
  audio exceeds 64 MiB. The Site refuses that export before sharing either part.
- On disposable samples only, verify rename and confirmed **Move to Trash** on
  the Mac. Check offline and reconnect behavior. Use **Remove token** on the
  iPad to forget the credential. To revoke a lost device, rotate the shared
  token on the Mac and re-pair trusted clients.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Token Required | TalkMap answered. Check that the Mac saved the token and this Safari profile has the same one. |
| Offline or connection blocked | Check Tailscale, Mac sleep, Serve, browser network permission and the Site origin. An origin refusal can look like an offline Mac. |
| Connected but no language picker | Check the separate M5 speech endpoint and speech order. Enable transcription. |
| No Send action | Finish recording, save a valid bridge address and token, and check that audio is available. |
| Cannot prepare complete recording | Keep the separate files. Multiple parts require a supported WebM/Opus join. |
| Unconfirmed send | Check the library first. Use **Retry audio only** if offered. Avoid reloading and repeating the entire send. |

Record the build, device/OS, sanitized outcome and duration for each check.
This checklist records required tests, not a report of iPad acceptance.
See the [API](TALKMAP_BRIDGE_API.md) and [export decision](adr/ADR-075-shared-library-export.md).
