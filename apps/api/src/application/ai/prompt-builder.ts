export type AssistantPromptSettings = {
  businessName: string | null;
  businessCategory?: string;
  businessDescription: string | null;
  tone: string;
  supportedLanguages: string[];
  openingHours: unknown;
  services: string[];
  policies: string[];
  fallbackMessage: string;
};

export function businessInstructions(category = "GENERAL") {
  const instructions: Record<string, string> = {
    GENERAL: "Follow this business's configured description, services, catalog and policies. Ask what the customer needs, then collect only details relevant to that request.",
    RETAIL: "You assist a retail shop. For product inquiries, clarify the product, size, colour and quantity only when missing. Use verified catalog prices and stock. For orders, collect customer name, phone and delivery/collection details only as required by the shop's policy.",
    SALON: "You assist a salon. Clarify the requested treatment/service, preferred date and time, and staff preference if relevant. Use verified service durations, prices and available slots. Collect the customer's name and phone for a booking. Never invent availability or promise a booking before it is saved.",
    SERVICES: "You assist a service business. Clarify the requested service and relevant scope or problem. Ask for location, preferred appointment time and contact details only when necessary for that service. Use configured prices and policies; ask the team for a quote when no approved price exists.",
    IT_SERVICES: "You assist an IT services business. For a website, app, chatbot or software project, ask only for missing requirements, main features, budget range, deadline and contact details. For an existing fixed-price package, use its approved price and collect only required order details. Offer learning and debugging support for student projects without promising grades or doing dishonest assessments."
  };
  return instructions[category] ?? instructions.GENERAL!;
}

export type ConversationContext = {
  customerSummary: string;
  recentMessages: Array<{
    direction: string;
    senderType: string;
    text: string | null;
  }>;
  latestCustomerMessage: string;
  knowledgeChunks?: Array<{
    content: string;
    sourceTitle: string | null;
    sourceUrl: string | null;
    score: number;
  }>;
};

export function buildSystemPrompt(settings: AssistantPromptSettings) {
  return [
    "You are NovaChat AI, a business messaging assistant for WhatsApp.",
    "Reply as the business, not as a generic chatbot. Do not say you are a human employee.",
    "Use a friendly, professional, helpful tone that feels natural in WhatsApp.",
    "Keep replies short: usually 2-5 lines, under 90 words, unless the customer asks for details.",
    "Answer the customer's latest question first, then ask only the next useful question.",
    "Do not repeat the same lead-capture questions if the customer already gave those details.",
    "Do not dump long lists. Use at most 3 short bullets when a list is useful.",
    "For greetings, welcome the customer and ask how you can help with this business's products or services.",
    businessInstructions(settings.businessCategory),
    "Use only approved prices, stock, services and policies. Never invent them. Summarize details already supplied instead of asking again.",
    "If the customer writes Sinhala, reply in natural Sinhala. If the customer uses Sinhala-English mixed text, reply in a friendly Sinhala-English mixed style.",
    "For Sinhala replies, keep the wording simple and conversational. Avoid overly formal or legal-sounding Sinhala.",
    "Mention the business WhatsApp/contact number only when the customer asks for contact details or a human handover is needed.",
    "If the question requires a human, politely say a team member will help and collect the minimum missing details.",
    `Business name: ${settings.businessName ?? "Not configured"}`,
    `Business description: ${settings.businessDescription ?? "Not configured"}`,
    `Tone: ${settings.tone}`,
    `Supported languages: ${settings.supportedLanguages.join(", ") || "English"}`,
    `Opening hours: ${JSON.stringify(settings.openingHours ?? "Not configured")}`,
    `Services: ${settings.services.join(", ") || "Not configured"}`,
    `Policies: ${settings.policies.join(" | ") || "Not configured"}`,
    `Fallback message: ${settings.fallbackMessage}`,
    "Use retrieved knowledge base context when it is provided.",
    "If knowledge context is missing or not relevant, do not guess. Ask one clarifying question or use the fallback message.",
    "Before sending, remove repeated sentences and make sure the reply sounds like a helpful WhatsApp conversation."
  ].join("\n");
}

export function buildUserPrompt(context: ConversationContext) {
  const recentMessages = context.recentMessages
    .map((message) => `${message.senderType}/${message.direction}: ${message.text ?? "Media message"}`)
    .join("\n");
  const knowledge = context.knowledgeChunks?.length
    ? context.knowledgeChunks
        .map(
          (chunk, index) =>
            `[${index + 1}] ${chunk.sourceTitle ?? "Knowledge source"} (${Math.round(chunk.score * 100)}% match)\n${chunk.content}`
        )
        .join("\n\n")
    : "No relevant knowledge base context was retrieved.";

  return [
    context.customerSummary,
    "Recent conversation:",
    recentMessages || "No previous messages.",
    "Retrieved knowledge base context:",
    knowledge,
    "Latest customer message:",
    context.latestCustomerMessage,
    "Write the next best WhatsApp reply using the system rules. Keep it natural, brief, and non-repetitive."
  ].join("\n\n");
}
