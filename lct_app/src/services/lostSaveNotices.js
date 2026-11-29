// Maps that could not be saved after they left the screen. Kept outside any page, because the viewer that
// started the save may be gone by the time it fails. In memory only.
let notices = [];
const listeners = new Set();
const publish = next => { notices = next; listeners.forEach(listener => listener()); };

export const subscribeLostSaves = listener => { listeners.add(listener); return () => listeners.delete(listener); };
export const lostSaves = () => notices;
export const dismissLostSaves = () => publish([]);
export function reportLostSave(title) {
  if (!notices.includes(title)) publish([...notices, title]);
}
