export type DashboardOverview = {
  generatedAt: string;
  period: { from: string; to: string; timezone: "UTC" };
  totals: {
    conversations: number;
    aiRepliesSent: number;
    leads: number;
    orders: number;
    appointments: number;
    customers: number;
    openConversations: number;
  };
  paidOrders: Array<{ currency: string; amount: number; count: number }>;
  activity: Array<{ day: string; conversations: number; leads: number }>;
  pipeline: Array<{ id: string; name: string; count: number }>;
  recentConversations: Array<{
    id: string;
    customer: string;
    status: string;
    humanHandover: boolean;
    aiEnabled: boolean;
    lastMessageAt: string;
    preview: string;
    channel: string;
  }>;
  campaigns: Array<{ status: string; count: number }>;
  setup: {
    assistantEnabled: boolean;
    activeAgents: number;
    publishedChatbots: number;
    readyDocuments: number;
    connectedWhatsAppAccounts: number;
  };
};
