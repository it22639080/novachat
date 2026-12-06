"use client";
import { useReducedMotion } from "framer-motion";
import type { AnalyticsOverview } from "@/lib/analytics-types";
import {
  Area,
  ComposedChart,
  Legend,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from "recharts";
function chartTooltip() {
  return {
    borderRadius: 8,
    border: "1px solid hsl(var(--border))",
    background: "hsl(var(--card))",
    color: "hsl(var(--foreground))"
  };
}
const pieColors = ["#188b74", "#8dbda4", "#dca879", "#91a3c4"];

export function BusinessTrendChart({ series }: { series: AnalyticsOverview["series"] }) {
  const reducedMotion = useReducedMotion();
  return (
    <ResponsiveContainer width="100%" height="100%">
      <ComposedChart accessibilityLayer data={series} margin={{ left: 0, right: 8, top: 8 }}>
        <defs>
          <linearGradient id="analyticsRevenue" x1="0" x2="0" y1="0" y2="1">
            <stop offset="5%" stopColor="var(--nova-teal)" stopOpacity={0.25} />
            <stop offset="95%" stopColor="var(--nova-teal)" stopOpacity={0.02} />
          </linearGradient>
        </defs>
        <CartesianGrid strokeDasharray="3 3" className="stroke-border" vertical={false} />
        <XAxis dataKey="date" tickLine={false} axisLine={false} fontSize={12} />
        <YAxis
          yAxisId="count"
          tickLine={false}
          axisLine={false}
          fontSize={11}
          width={36}
          allowDecimals={false}
        />
        <YAxis
          yAxisId="money"
          orientation="right"
          tickLine={false}
          axisLine={false}
          fontSize={10}
          width={54}
        />
        <Legend />
        <Tooltip contentStyle={chartTooltip()} />
        <Area
          yAxisId="money"
          type="monotone"
          dataKey="revenue"
          name="Revenue"
          stroke="var(--nova-teal)"
          fill="url(#analyticsRevenue)"
          strokeWidth={2.5}
          isAnimationActive={reducedMotion === false}
          animationDuration={900}
        />
        <Line
          yAxisId="count"
          type="monotone"
          dataKey="conversations"
          name="Conversations"
          stroke="#91a3c4"
          strokeWidth={2}
          dot={false}
          isAnimationActive={reducedMotion === false}
          animationDuration={900}
        />
        <Line
          yAxisId="count"
          type="monotone"
          dataKey="appointments"
          name="Appointments"
          stroke="#dca879"
          strokeWidth={2}
          dot={false}
          isAnimationActive={reducedMotion === false}
          animationDuration={900}
        />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

export function LeadConversionChart({
  leadPie
}: {
  leadPie: Array<{ name: string; value: number }>;
}) {
  const reducedMotion = useReducedMotion();
  return (
    <ResponsiveContainer width="100%" height="100%">
      <PieChart>
        <Pie
          data={leadPie}
          dataKey="value"
          nameKey="name"
          innerRadius={70}
          outerRadius={100}
          paddingAngle={4}
          stroke="hsl(var(--card))"
          isAnimationActive={reducedMotion === false}
          animationDuration={900}
        >
          {leadPie.map((_, index) => (
            <Cell key={index} fill={pieColors[index % pieColors.length]} />
          ))}
        </Pie>
        <Tooltip contentStyle={chartTooltip()} />
        <Legend />
      </PieChart>
    </ResponsiveContainer>
  );
}

export function ProductRevenueChart({ products }: { products: AnalyticsOverview["topProducts"] }) {
  const reducedMotion = useReducedMotion();
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={products} layout="vertical" margin={{ left: 24 }}>
        <CartesianGrid strokeDasharray="3 3" className="stroke-border" horizontal={false} />
        <XAxis type="number" hide />
        <YAxis
          dataKey="name"
          type="category"
          width={120}
          tickLine={false}
          axisLine={false}
          fontSize={12}
        />
        <Tooltip contentStyle={chartTooltip()} />
        <Bar
          dataKey="revenue"
          name="Revenue"
          fill="var(--nova-teal)"
          radius={[0, 6, 6, 0]}
          isAnimationActive={reducedMotion === false}
          animationDuration={900}
        />
      </BarChart>
    </ResponsiveContainer>
  );
}

export function AiActivityChart({ series }: { series: AnalyticsOverview["series"] }) {
  const reducedMotion = useReducedMotion();
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={series}>
        <CartesianGrid strokeDasharray="3 3" className="stroke-border" vertical={false} />
        <XAxis dataKey="date" tickLine={false} axisLine={false} fontSize={12} />
        <YAxis
          yAxisId="replies"
          tickLine={false}
          axisLine={false}
          fontSize={11}
          width={36}
          allowDecimals={false}
        />
        <YAxis
          yAxisId="cost"
          orientation="right"
          tickLine={false}
          axisLine={false}
          fontSize={10}
          width={44}
        />
        <Legend />
        <Tooltip contentStyle={chartTooltip()} />
        <Line
          yAxisId="replies"
          type="monotone"
          dataKey="aiResponses"
          name="AI replies (left)"
          stroke="var(--nova-teal)"
          strokeWidth={2.5}
          dot={false}
          isAnimationActive={reducedMotion === false}
          animationDuration={900}
        />
        <Line
          yAxisId="cost"
          type="monotone"
          dataKey="aiCost"
          name="Est. cost (right)"
          stroke="#dca879"
          strokeWidth={2}
          dot={false}
          isAnimationActive={reducedMotion === false}
          animationDuration={900}
        />
      </LineChart>
    </ResponsiveContainer>
  );
}
