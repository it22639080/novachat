import Link from "next/link";
import type { DashboardOverview } from "@novachat/shared-types";
import { CheckCircle2, Circle, ArrowUpRight } from "lucide-react";
import { Card, CardHeader, CardTitle, CardContent, CardDescription } from "@novachat/ui";

export function AutomationSetup({ setup }: { setup: DashboardOverview["setup"] }) {
  const steps = [
    {
      label: "WhatsApp connection",
      done: setup.connectedWhatsAppAccounts > 0,
      detail: `${setup.connectedWhatsAppAccounts} connected`,
      href: "/settings"
    },
    {
      label: "AI assistant",
      done: setup.assistantEnabled,
      detail: setup.assistantEnabled ? "Enabled" : "Not enabled",
      href: "/ai-assistant"
    },
    {
      label: "AI agents",
      done: setup.activeAgents > 0,
      detail: `${setup.activeAgents} active`,
      href: "/ai-agents"
    },
    {
      label: "Knowledge base",
      done: setup.readyDocuments > 0,
      detail: `${setup.readyDocuments} ready`,
      href: "/knowledge-base"
    },
    {
      label: "Chatbot flows",
      done: setup.publishedChatbots > 0,
      detail: `${setup.publishedChatbots} published`,
      href: "/chatbot-builder"
    }
  ];
  const complete = steps.filter((step) => step.done).length;
  return (
    <Card className="nova-setup-card">
      <CardHeader>
        <CardTitle>Your workspace, connected</CardTitle>
        <CardDescription>Configuration status at your last refresh.</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="nova-setup-head">
          <div
            className="nova-progress-ring"
            role="img"
            aria-label={`${complete} of ${steps.length} setup areas configured`}
          >
            <svg viewBox="0 0 82 82" aria-hidden="true">
              <circle
                cx="41"
                cy="41"
                r="34"
                fill="none"
                stroke="hsl(var(--muted))"
                strokeWidth="6"
              />
              <circle
                cx="41"
                cy="41"
                r="34"
                fill="none"
                stroke="var(--nova-teal)"
                strokeWidth="6"
                strokeLinecap="round"
                strokeDasharray={`${(complete / steps.length) * 213.63} 213.63`}
              />
            </svg>
            <span>
              {complete}/{steps.length}
            </span>
          </div>
          <div>
            <p className="text-sm font-semibold">
              {complete === steps.length ? "Looking connected." : "Build your momentum."}
            </p>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              Choose the tools that work
              <br />
              for your business.
            </p>
          </div>
        </div>
        {steps.map((step) => (
          <Link key={step.href} href={step.href} className="nova-setup-item">
            {step.done ? (
              <CheckCircle2 size={16} className="text-primary" />
            ) : (
              <Circle size={16} className="text-muted-foreground" />
            )}
            <strong className="font-medium">{step.label}</strong>
            <span>{step.detail}</span>
            <ArrowUpRight size={13} />
          </Link>
        ))}
      </CardContent>
    </Card>
  );
}
