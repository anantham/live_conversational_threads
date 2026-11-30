import { useSyncExternalStore } from "react";
import { dismissLostSaves, lostSaves, subscribeLostSaves } from "../../services/lostSaveNotices";

/**
 * Names the maps whose save failed after they left the screen. It says only what that proves: the copy on
 * this device may have been saved again since. Mounted beside the app (main.jsx).
 */
export default function LostSaveAlert() {
  const notices = useSyncExternalStore(subscribeLostSaves, lostSaves);
  if (!notices.length) return null;
  return (
    <div role="alert" className="fixed inset-x-4 bottom-4 z-50 mx-auto flex max-h-[50dvh] max-w-xl items-start justify-between gap-3 overflow-y-auto rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-900">
      <div>
        {notices.map(({ id, title }) => (
          <p key={id}>A save of “{title}” failed after you left it. Its copy on this device may be missing, or may lack what you last changed.</p>
        ))}
      </div>
      <button type="button" onClick={dismissLostSaves} className="min-h-11 shrink-0 px-2 underline underline-offset-2">Dismiss</button>
    </div>
  );
}
