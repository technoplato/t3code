import { requireOptionalNativeModule } from "expo";

import { getMessages } from "gt-react-native";
import { AppState } from "react-native";

import { createAgentActivityWidgetPublisher } from "./agentActivityWidgetPublisher";

const publisher = createAgentActivityWidgetPublisher({
  write: async (timeline) => {
    if (!requireOptionalNativeModule("ExpoWidgets")) return;
    const { default: widget } = await import("./AgentActivityWidget");
    widget.updateTimeline(timeline);
  },
  messages: getMessages,
  isAppActive: () => AppState.currentState === "active",
  subscribeAppState: (onChange) => {
    const subscription = AppState.addEventListener("change", onChange);
    return () => subscription.remove();
  },
});

export const publishAgentActivityWidget = publisher.publish;
export const republishAgentActivityWidget = publisher.republish;
