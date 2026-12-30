import { AccountSection } from "./AccountSection";
import { AllowedFoldersSection } from "./AllowedFoldersSection";
import { DayEndPanel } from "./DayEndPanel";
import { EmbeddingPanel } from "./EmbeddingPanel";
import { SpacesFolderSection } from "./SpacesFolderSection";

/** Admin › General: the folders, when a day ends, the password and logging out, and who may embed Meatspace. */
export function GeneralSection() {
  return (
    <>
      <SpacesFolderSection />
      <AllowedFoldersSection />
      <DayEndPanel />
      <AccountSection />
      <EmbeddingPanel />
    </>
  );
}
