"use client";
import * as React from "react";
import { useReducedMotion } from "framer-motion";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from "recharts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@novachat/ui";

type ChartPoint = { day: string; conversations: number; leads: number };
export function ChartCard({
  title,
  description,
  data
}: {
  title: string;
  description: string;
  data: ChartPoint[];
}) {
  const id = React.useId().replace(/:/g, "");
  const reducedMotion = useReducedMotion();
  const [shown, setShown] = React.useState({ conversations: true, leads: true });
  const conversations = data.reduce((sum, row) => sum + row.conversations, 0);
  const leads = data.reduce((sum, row) => sum + row.leads, 0);
  return (
    <Card>
      <CardHeader className="gap-4 pb-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <CardTitle>{title}</CardTitle>
          <CardDescription className="mt-1">{description}</CardDescription>
        </div>
        <div className="nova-chart-legend">
          {(["conversations", "leads"] as const).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={shown[key]}
              aria-label={`Show ${key}`}
              onClick={() => setShown((value) => ({ ...value, [key]: !value[key] }))}
            >
              <i style={{ background: key === "conversations" ? "var(--nova-teal)" : "#91a3c4" }} />
              {key === "conversations" ? "Conversations" : "Leads"}
            </button>
          ))}
        </div>
      </CardHeader>
      <CardContent>
        <div className="nova-chart-stat">
          <div>
            <strong>{conversations.toLocaleString()}</strong>
            <span>Conversations · 7 days</span>
          </div>
          <div>
            <strong>{leads.toLocaleString()}</strong>
            <span>New leads · 7 days</span>
          </div>
        </div>
        {!conversations && !leads ? (
          <p className="nova-chart-zero">
            A fresh start. Your chart will grow as conversations and leads come in.
          </p>
        ) : null}
        <div
          className="h-64 w-full"
          role="img"
          aria-label={`Seven-day activity: ${conversations} conversations and ${leads} leads. Exact values are available in the table below.`}
        >
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <AreaChart
              accessibilityLayer
              data={data}
              margin={{ left: -15, right: 10, top: 10, bottom: 0 }}
            >
              <defs>
                <linearGradient id={`${id}-conversations`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--nova-teal)" stopOpacity={0.22} />
                  <stop offset="100%" stopColor="var(--nova-teal)" stopOpacity={0} />
                </linearGradient>
                <linearGradient id={`${id}-leads`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#91a3c4" stopOpacity={0.14} />
                  <stop offset="100%" stopColor="#91a3c4" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="4 6" stroke="hsl(var(--border))" vertical={false} />
              <XAxis
                dataKey="day"
                tickLine={false}
                axisLine={false}
                tickMargin={12}
                fontSize={11}
                minTickGap={15}
              />
              <YAxis
                tickLine={false}
                axisLine={false}
                fontSize={11}
                width={42}
                allowDecimals={false}
              />
              <Tooltip
                cursor={{ stroke: "hsl(var(--ring))", strokeDasharray: "4 4" }}
                contentStyle={{
                  borderRadius: 14,
                  border: "1px solid hsl(var(--border))",
                  background: "hsl(var(--card))",
                  color: "hsl(var(--foreground))"
                }}
              />
              <Area
                hide={!shown.conversations}
                type="monotone"
                dataKey="conversations"
                name="Conversations"
                stroke="var(--nova-teal)"
                strokeWidth={2.5}
                fill={`url(#${id}-conversations)`}
                isAnimationActive={reducedMotion === false}
                animationDuration={850}
                animationEasing="ease-out"
                activeDot={{ r: 5, stroke: "hsl(var(--card))", strokeWidth: 3 }}
              />
              <Area
                hide={!shown.leads}
                type="monotone"
                dataKey="leads"
                name="Leads"
                stroke="#91a3c4"
                strokeWidth={2}
                strokeDasharray="4 3"
                fill={`url(#${id}-leads)`}
                isAnimationActive={reducedMotion === false}
                animationDuration={1000}
                animationEasing="ease-out"
                activeDot={{ r: 4 }}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
        <details className="nova-chart-table">
          <summary>View the numbers</summary>
          <table>
            <caption className="sr-only">Seven-day conversations and leads</caption>
            <thead>
              <tr>
                <th scope="col">Day</th>
                <th scope="col">Conversations</th>
                <th scope="col">Leads</th>
              </tr>
            </thead>
            <tbody>
              {data.map((row) => (
                <tr key={row.day}>
                  <th scope="row">{row.day}</th>
                  <td>{row.conversations}</td>
                  <td>{row.leads}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </CardContent>
    </Card>
  );
}
