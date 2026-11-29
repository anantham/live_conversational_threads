import PropTypes from "prop-types";

/** Says that a map which is no longer on screen could not be saved. It belongs to no map's own status. */
export default function LostSaveAlert({ message, onDismiss }) {
  if (!message) return null;
  return (
    <div role="alert" className="fixed inset-x-4 bottom-4 z-50 mx-auto flex max-w-xl items-start justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-900">
      <span>{message}</span>
      <button type="button" onClick={onDismiss} className="min-h-11 shrink-0 px-2 underline underline-offset-2">Dismiss</button>
    </div>
  );
}
LostSaveAlert.propTypes = { message: PropTypes.string, onDismiss: PropTypes.func.isRequired };
