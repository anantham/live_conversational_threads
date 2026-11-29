import { useSyncExternalStore } from "react";
import { dismissLostSaves, lostSaves, subscribeLostSaves } from "../../services/lostSaveNotices";

/** Names the maps that could not be saved after they left the screen. Mounted beside the app (main.jsx). */
export default function LostSaveAlert() {
  const titles = useSyncExternalStore(subscribeLostSaves, lostSaves);
  if (!titles.length) return null;
  return (
    <div role="alert" className="fixed inset-x-4 bottom-4 z-50 mx-auto flex max-h-[50dvh] max-w-xl items-start justify-between gap-3 overflow-y-auto rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-900">
      <div>
        {titles.map((title) => (
          <p key={title}>“{title}”, which you had open before, could not be saved on this device. Anything not saved before is lost unless you downloaded it.</p>
        ))}
      </div>
      <button type="button" onClick={dismissLostSaves} className="min-h-11 shrink-0 px-2 underline underline-offset-2">Dismiss</button>
    </div>
  );
}
