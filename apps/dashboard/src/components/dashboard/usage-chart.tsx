"use client";
import { useReducedMotion } from "framer-motion";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from "recharts";
export type CostDay = {
  date: string;
  aiReplies: number;
  whatsappMessages: number;
  aiCost: number;
  inputTokens: number;
  outputTokens: number;
};
export function UsageChart({ costs }: { costs: CostDay[] }) {
  const reducedMotion = useReducedMotion();
  return (
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={costs}>
        <defs>
          <linearGradient id="aiUsage" x1="0" x2="0" y1="0" y2="1">
            <stop offset="5%" stopColor="#22c55e" stopOpacity={0.35} />
            <stop offset="95%" stopColor="#22c55e" stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid strokeDasharray="3 3" opacity={0.18} />
        <XAxis dataKey="date" tickLine={false} axisLine={false} fontSize={12} />
        <YAxis tickLine={false} axisLine={false} fontSize={12} />
        <Tooltip />
        <Legend />
        <Area
          type="monotone"
          dataKey="aiReplies"
          name="AI replies"
          stroke="var(--nova-teal)"
          strokeWidth={2.5}
          fill="url(#aiUsage)"
          isAnimationActive={reducedMotion === false}
          animationDuration={900}
        />
        <Area
          type="monotone"
          dataKey="whatsappMessages"
          name="WhatsApp messages"
          stroke="#91a3c4"
          strokeWidth={2}
          fill="transparent"
          isAnimationActive={reducedMotion === false}
          animationDuration={900}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}
