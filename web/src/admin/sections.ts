import type { ComponentType } from "react";
import { FlowsSection } from "../flows/FlowsSection";
import { LinksSection } from "../linked/LinksSection";
import { OverviewSection } from "../overview/OverviewSection";
import type { Spaces } from "../spaces/spaces";
import { TasksTable } from "../tasks/TasksTable";
import type { IconName } from "../ui/icons";
import { AccountSection } from "./AccountSection";
import { AgentClisSection } from "./AgentClisSection";
import { AllowedFoldersSection } from "./AllowedFoldersSection";
import { AppSettingsSection } from "./AppSettingsSection";
import { HostsSection } from "./HostsSection";
import { InstructionsSection } from "./InstructionsSection";
import { NotificationsSection } from "./NotificationsSection";
import { ReportingSection } from "./ReportingSection";
import { RolesSection } from "./RolesSection";
import { SharingSection } from "./SharingSection";
import { ShortcutsSection } from "./ShortcutsSection";
import { SPACES_FOLDER_ABOUT, SpacesFolderSection } from "./SpacesFolderSection";

/** One of Admin's sections: its id (in the URL), its name and icon in the list, and what it shows. */
export type AdminSection = {
  id: string;
  label: string;
  icon: IconName;
  /** What the page is for, under its title, where its name and headings don't say. */
  about?: string;
  /** `item` is what the address names within the section. */
  Body: ComponentType<{ spaces: Spaces; item?: string | undefined }>;
};

/** Admin's sections, in the order its list shows them. */
export const ADMIN_SECTIONS: AdminSection[] = [
  { id: "overview", label: "Overview", icon: "alert", Body: OverviewSection },
  {
    id: "tasks",
    label: "All schedules",
    icon: "clock",
    about: "Prompts, commands and workflows that run by themselves at set times, in any space.",
    Body: TasksTable,
  },
  {
    id: "workflows",
    label: "Workflows",
    icon: "layers",
    about:
      "Steps drawn as a diagram for agents to follow. Name one to an agent or put it on a schedule; agents can also start the ones you allow.",
    Body: FlowsSection,
  },
  {
    id: "roles",
    label: "Roles",
    icon: "role",
    about:
      "A role gives an agent its instructions, tools and model. Pick one for a space; agents also use them for the helpers they start.",
    Body: RolesSection,
  },
  {
    id: "instructions",
    label: "Instructions & skills",
    icon: "book",
    about: "The instructions your agents follow.",
    Body: InstructionsSection,
  },
  {
    id: "sharing",
    label: "Sharing",
    icon: "copy",
    about:
      "Copies your agents' instructions, skills, roles and more to your other machines, and takes what linked Meatspaces offer.",
    Body: SharingSection,
  },
  {
    id: "hosts",
    label: "Hosts",
    icon: "server",
    about: "Machines this Meatspace runs agents on. To connect to another Meatspace, use Links.",
    Body: HostsSection,
  },
  {
    id: "links",
    label: "Links",
    icon: "globe",
    about:
      "Connections to other Meatspaces, such as one on another computer. A link you add here can't message or copy anything until you allow it.",
    Body: LinksSection,
  },
  {
    id: "reporting",
    label: "Reporting",
    icon: "layers",
    about: "How you and your agents learn what other spaces did: summaries of their work, and briefings on what's new.",
    Body: ReportingSection,
  },
  {
    id: "notifications",
    label: "Notifications",
    icon: "bell",
    about: "Alerts on your phone or computer when a space needs attention.",
    Body: NotificationsSection,
  },
  {
    id: "agent-clis",
    label: "Agent CLIs",
    icon: "term",
    about:
      "The programs that run your agents (Claude Code, Codex) on Meatspace's machine, and the accounts they're logged in to.",
    Body: AgentClisSection,
  },
  {
    id: "spaces-folder",
    label: "Spaces folder",
    icon: "dir",
    about: SPACES_FOLDER_ABOUT,
    Body: SpacesFolderSection,
  },
  {
    id: "allowed-folders",
    label: "Allowed folders",
    icon: "dir",
    about:
      "Extra folders agents on Meatspace's machine may work in, subfolders included. The projects folder (normally ~/Projects) and the spaces folder are always allowed.",
    Body: AllowedFoldersSection,
  },
  { id: "shortcuts", label: "Keyboard shortcuts", icon: "keyboard", Body: ShortcutsSection },
  {
    id: "account",
    label: "Account",
    icon: "lock",
    Body: AccountSection,
  },
  {
    id: "app",
    label: "App settings",
    icon: "sliders",
    about:
      "Text size, font and color scheme are remembered by this browser. The other settings apply to all of Meatspace.",
    Body: AppSettingsSection,
  },
];
