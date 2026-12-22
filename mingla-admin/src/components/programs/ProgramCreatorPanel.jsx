// #4847 M60 (spec 6.3) — a Creator Programme member who has no Creators card yet, opened from the Creators board's
// first column, "New in the programme". The panel holds their card block (the Grade block and Make the card, the same
// grader every response uses: flows_response_grade / flows_response_make_card with source creator_profiles) and the
// Creator Programme section (Review, Conversation, History and the decision bar). Once the card is made the member
// moves into the board's columns and opens as their card.
import { Drawer } from "../ui/Drawer";
import { ResponsePanel } from "../flows/ResponsePanel";
import { CreatorProgramSection } from "./CreatorProgramSection";

export function ProgramCreatorPanel({ creatorId, onClose, onOpenSide = null }) {
  const changed = () => window.dispatchEvent(new Event("mingla:next-up-changed"));
  return (
    <Drawer open onClose={onClose} title="Creator">
      <div data-program-creator-panel={creatorId} className="flex min-w-0 flex-col gap-5">
        <ResponsePanel responseId={`creator_profiles:${creatorId}`} onOpenSide={onOpenSide} />
        <CreatorProgramSection creatorId={creatorId} onChanged={changed} />
      </div>
    </Drawer>
  );
}
