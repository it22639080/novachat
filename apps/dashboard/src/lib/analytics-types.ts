export type AnalyticsOverview = {
  range: { from: string; to: string; timezone: string };
  stats: {
    totalConversations: number;
    newConversations: number;
    aiHandledConversations: number;
    humanHandovers: number;
    averageResponseTimeMs: number;
    leadCount: number;
    leadConversionRate: number;
    revenue: number;
    orders: number;
    appointments: number;
    campaignStats: { recipients: number; sent: number; delivered: number; failed: number };
    aiResponseCount: number;
    aiCostEstimate: number;
  };
  series: Array<{
    date: string;
    conversations: number;
    leads: number;
    orders: number;
    revenue: number;
    appointments: number;
    aiResponses: number;
    aiCost: number;
    customers: number;
  }>;
  leadBreakdown: { open: number; won: number; lost: number; archived: number };
  orderBreakdown: { draft: number; confirmed: number; paid: number; fulfilled: number };
  agentPerformance: Array<{
    agentId: string;
    name: string;
    conversations: number;
    replies: number;
    resolved: number;
  }>;
  topProducts: Array<{ productId: string | null; name: string; quantity: number; revenue: number }>;
  ai: {
    responses: number;
    failed: number;
    blocked: number;
    promptTokens: number;
    outputTokens: number;
    averageLatencyMs: number;
    costEstimate: number;
  };
};
