import type { ComponentType, ReactNode } from "react";
import { FLOWS_ABOUT } from "../flows/FlowActions";
import { FlowsSection } from "../flows/FlowsSection";
import { LinkRoute } from "../linked/LinkRoute";
import { LinksSection } from "../linked/LinksSection";
import { OverviewSection } from "../overview/OverviewSection";
import type { Spaces } from "../spaces/spaces";
import { TasksTable } from "../tasks/TasksTable";
import type { IconName } from "../ui/icons";
import { AgentClisSection } from "./AgentClisSection";
import { AppearanceSection } from "./AppearanceSection";
import { GeneralSection } from "./GeneralSection";
import { HostsSection } from "./HostsSection";
import { InstructionsSection } from "./InstructionsSection";
import { MachinePage } from "./MachinePage";
import { NotificationsSection } from "./NotificationsSection";
import { ReportingSection } from "./ReportingSection";
import { RolesSection } from "./RolesSection";
import { SharingSection } from "./SharingSection";
import { ShortcutsSection } from "./ShortcutsSection";

/** One of Admin's pages: its id (in the URL), its name and icon in the list, and what it shows. */
export type AdminSection = {
  id: string;
  label: string;
  icon: IconName;
  /** What its things are, under its title: at most two short sentences. */
  about: string;
  /** `item` is what the address names within the page. */
  Body: ComponentType<{ spaces: Spaces; item?: string | undefined }>;
  /** The page of one thing in it, where the address names one. `list`: the page as it is without. */
  Item?: ComponentType<{ spaces: Spaces; item: string; part?: string | undefined; list: ReactNode }>;
};

/** Admin's pages in the order its list shows them, grouped under a small label (Overview has none). */
export const ADMIN_GROUPS: { label?: string; pages: AdminSection[] }[] = [
  {
    pages: [
      {
        id: "overview",
        label: "Overview",
        icon: "alert",
        about: "What needs you, what works and the version you're on.",
        Body: OverviewSection,
      },
    ],
  },
  {
    label: "Agents",
    pages: [
      {
        id: "instructions",
        label: "Instructions & skills",
        icon: "book",
        about: "What your agents are told, and the skills they can use.",
        Body: InstructionsSection,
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
        id: "agent-clis",
        label: "Accounts & defaults",
        icon: "term",
        about: "The agent programs and logins your agents run on, and what a new space starts with.",
        Body: AgentClisSection,
      },
      {
        id: "reporting",
        label: "Summaries & background work",
        icon: "summary",
        about:
          "Summaries and briefings tell you and your agents what other spaces did. Meatspace writes them in the background.",
        Body: ReportingSection,
      },
      {
        id: "sharing",
        label: "Sharing",
        icon: "copy",
        about:
          "What's copied to your other machines and from linked Meatspaces is chosen on their pages. Here is what needs your OK and what isn't copied.",
        Body: SharingSection,
      },
    ],
  },
  {
    label: "Automation",
    pages: [
      {
        id: "tasks",
        label: "Schedules",
        icon: "clock",
        about: "Prompts, commands and workflows that run by themselves at set times, in any space of this Meatspace.",
        Body: TasksTable,
      },
      { id: "workflows", label: "Workflows", icon: "layers", about: FLOWS_ABOUT, Body: FlowsSection },
    ],
  },
  {
    label: "Machines",
    pages: [
      {
        id: "hosts",
        label: "Ephemeral environments",
        icon: "server",
        about: "Machines made for a space, which you can delete with it. Your other machines are further down.",
        Body: HostsSection,
        Item: MachinePage,
      },
      {
        id: "links",
        label: "Links",
        icon: "globe",
        about:
          "Connections to other Meatspaces, such as one on another computer. A link you add here can't message or copy anything until you allow it.",
        Body: LinksSection,
        Item: LinkRoute,
      },
    ],
  },
  {
    label: "Meatspace",
    pages: [
      {
        id: "general",
        label: "General",
        icon: "sliders",
        about:
          "Settings for all of Meatspace: folders, daily goals, your password and which websites may embed Meatspace.",
        Body: GeneralSection,
      },
      {
        id: "appearance",
        label: "Appearance",
        icon: "palette",
        about: "Text size, fonts and colors, remembered by this browser only.",
        Body: AppearanceSection,
      },
      {
        id: "notifications",
        label: "Notifications",
        icon: "bell",
        about: "Alerts on your phone or computer when a space needs attention.",
        Body: NotificationsSection,
      },
      {
        id: "shortcuts",
        label: "Keyboard shortcuts",
        icon: "keyboard",
        about: "Keys for getting around Meatspace.",
        Body: ShortcutsSection,
      },
    ],
  },
];

export const ADMIN_SECTIONS = ADMIN_GROUPS.flatMap((g) => g.pages);
