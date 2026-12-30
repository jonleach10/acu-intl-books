// A needs-attention item as a paper slip that opens in place. It draws what item-view.ts says and decides nothing itself.

import { useId } from "react";
import { ItemDetails } from "./ItemPanel";
import type { SlipView } from "./item-view";
import type { ItemClicks } from "./useItemClicks";

interface SlipProps {
  slip: SlipView;
  torn?: boolean;
  onPress: () => void;
  clicks: ItemClicks;
}

/** A receipt's slip has a torn edge; any other item's is a plain card. */
export function Slip({ slip, torn, onPress, clicks }: SlipProps) {
  const detailsId = useId();
  const { id, name, about, says, waits, tag, open, facts } = slip;
  return (
    <li className={`slip${torn ? " slip--torn" : ""}${open ? " slip--open" : ""}`}>
      {about !== "" && <span className="label">{about}</span>}
      <button
        type="button"
        className="link link-button slip__name"
        aria-expanded={open}
        aria-controls={open ? detailsId : undefined}
        onClick={onPress}
      >
        {name}
      </button>
      {says.map((sentence) => (
        <p key={sentence} className="slip__says">
          {sentence}
        </p>
      ))}
      {waits && <p className="muted-note">{waits}</p>}
      {tag && <LabelTag label={tag} />}
      {open && (
        <div id={detailsId} className="slip__details">
          <ItemDetails id={id} name={name} words={{ says: [], facts }} on="open" clicks={clicks} />
        </div>
      )}
    </li>
  );
}

export function LabelTag({ label }: { label: string }) {
  return <span className="tag tag--brass">{label}</span>;
}
