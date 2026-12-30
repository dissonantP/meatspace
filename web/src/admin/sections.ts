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
import { SpacesFolderSection } from "./SpacesFolderSection";

/** One of Admin's sections: its id (in the URL), its name and icon in the list, and what it shows. */
export type AdminSection = {
  id: string;
  label: string;
  icon: IconName;
  /** `item` is what the address names within the section. */
  Body: ComponentType<{ spaces: Spaces; item?: string | undefined }>;
};

/** Admin's sections, in the order its list shows them. */
export const ADMIN_SECTIONS: AdminSection[] = [
  { id: "overview", label: "Overview", icon: "alert", Body: OverviewSection },
  { id: "tasks", label: "All schedules", icon: "clock", Body: TasksTable },
  { id: "workflows", label: "Workflows", icon: "layers", Body: FlowsSection },
  { id: "roles", label: "Roles", icon: "role", Body: RolesSection },
  { id: "instructions", label: "Instructions & skills", icon: "book", Body: InstructionsSection },
  { id: "sharing", label: "Sharing", icon: "copy", Body: SharingSection },
  { id: "hosts", label: "Hosts", icon: "server", Body: HostsSection },
  { id: "links", label: "Links", icon: "globe", Body: LinksSection },
  { id: "reporting", label: "Reporting", icon: "layers", Body: ReportingSection },
  { id: "notifications", label: "Notifications", icon: "bell", Body: NotificationsSection },
  { id: "agent-clis", label: "Agent CLIs", icon: "term", Body: AgentClisSection },
  { id: "spaces-folder", label: "Spaces folder", icon: "dir", Body: SpacesFolderSection },
  { id: "allowed-folders", label: "Allowed folders", icon: "dir", Body: AllowedFoldersSection },
  { id: "shortcuts", label: "Keyboard shortcuts", icon: "keyboard", Body: ShortcutsSection },
  { id: "account", label: "Account", icon: "lock", Body: AccountSection },
  { id: "app", label: "App settings", icon: "sliders", Body: AppSettingsSection },
];
