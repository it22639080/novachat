"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import { CalendarDays, Clock, MapPin, MessageCircle, Package, Search } from "lucide-react";
import type { PublicBusiness } from "@novachat/shared-types";
import { apiClient } from "@/lib/api-client";
import { businessWhatsAppLink } from "@/lib/business-links";

const themes = {
  EMERALD: "bg-emerald-700 hover:bg-emerald-800",
  BLUE: "bg-blue-700 hover:bg-blue-800",
  VIOLET: "bg-violet-700 hover:bg-violet-800"
};
const price = (amount: number, currency: string) =>
  `${currency} ${amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export default function StorePage() {
  const { slug } = useParams<{ slug: string }>();
  return <PublicStore key={slug} slug={slug} />;
}
function PublicStore({ slug }: { slug: string }) {
  const [data, setData] = React.useState<PublicBusiness | null>(null);
  const [search, setSearch] = React.useState("");
  const [query, setQuery] = React.useState("");
  const [productPage, setProductPage] = React.useState(1);
  const [servicePage, setServicePage] = React.useState(1);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [reload, setReload] = React.useState(0);
  React.useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({
      search: query,
      productPage: String(productPage),
      servicePage: String(servicePage)
    });
    void apiClient
      .get<PublicBusiness>(`/public/businesses/${encodeURIComponent(slug)}?${params}`, {
        signal: controller.signal,
        anonymous: true
      })
      .then((result) => {
        if (!controller.signal.aborted) {
          setData(result);
          document.title = result.profile.displayName;
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setData(null);
          setError(err instanceof Error ? err.message : "This website could not be loaded.");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [slug, query, productPage, servicePage, reload]);

  if (!data)
    return (
      <main className="nova-store flex min-h-screen items-center justify-center bg-slate-50 p-6 text-slate-900">
        <div className="max-w-lg rounded-2xl border bg-white p-8 text-center">
          <h1 className="text-2xl font-semibold">
            {loading ? "Loading business website..." : "Website unavailable"}
          </h1>
          {error ? (
            <>
              <p role="alert" className="mt-4 text-slate-600">
                {error}
              </p>
              <button
                className="mt-6 rounded-lg bg-slate-900 px-5 py-3 text-white"
                onClick={() => setReload((value) => value + 1)}
              >
                Try again
              </button>
            </>
          ) : null}
        </div>
      </main>
    );
  const { profile } = data;
  const contact = businessWhatsAppLink(
    data.whatsappNumber,
    `Hi ${profile.displayName}, I would like to know more about your business.`
  );
  const button = `${themes[profile.theme]} inline-flex items-center justify-center gap-2 rounded-lg px-4 py-3 text-sm font-semibold text-white transition`;
  function contactLink(message: string, label: string) {
    const href = businessWhatsAppLink(data!.whatsappNumber, message);
    return href ? (
      <a className={button} href={href} target="_blank" rel="noopener noreferrer">
        <MessageCircle className="h-4 w-4" />
        {label}
      </a>
    ) : (
      <p className="text-sm text-slate-500">
        WhatsApp is currently unavailable. Please use the business contact details.
      </p>
    );
  }
  return (
    <main className="nova-store min-h-screen bg-slate-50 text-slate-900" data-theme={profile.theme}>
      <header className="nova-store-header border-b bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-5 py-5">
          <div className="flex items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {profile.logoUrl ? (
              <img
                src={profile.logoUrl}
                alt=""
                referrerPolicy="no-referrer"
                className="h-12 w-12 rounded-xl object-contain"
              />
            ) : (
              <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-slate-100 text-xl font-bold">
                {profile.displayName.slice(0, 1)}
              </span>
            )}
            <span className="text-lg font-semibold">{profile.displayName}</span>
          </div>
          {contact ? (
            <a className={button} href={contact} target="_blank" rel="noopener noreferrer">
              <MessageCircle className="h-4 w-4" />
              Chat on WhatsApp
            </a>
          ) : null}
        </div>
      </header>
      <section className="nova-store-hero border-b bg-white">
        <div className="mx-auto grid max-w-6xl gap-8 px-5 py-14 md:grid-cols-[1.4fr_1fr]">
          <div>
            <p className="text-sm font-semibold uppercase tracking-widest text-slate-500">
              {profile.businessType === "RETAIL"
                ? "Shop our collection"
                : profile.businessType === "SERVICES"
                  ? "Services for you"
                  : "Products & services"}
            </p>
            <h1 className="mt-4 text-4xl font-semibold tracking-tight md:text-5xl">
              {profile.headline || profile.displayName}
            </h1>
            <p className="mt-6 whitespace-pre-line text-lg leading-8 text-slate-600">
              {profile.description}
            </p>
          </div>
          <div className="nova-store-contact rounded-2xl bg-slate-50 p-6">
            <h2 className="text-lg font-semibold">Visit or get in touch</h2>
            {profile.address ? (
              <p className="mt-4 flex gap-3 whitespace-pre-line">
                <MapPin className="mt-1 h-5 w-5 shrink-0 text-slate-500" />
                {profile.address}
              </p>
            ) : null}
            {profile.openingHours ? (
              <p className="mt-4 flex gap-3 whitespace-pre-line">
                <Clock className="mt-1 h-5 w-5 shrink-0 text-slate-500" />
                {profile.openingHours}
              </p>
            ) : null}
            {profile.contactEmail ? (
              <a
                className="mt-4 inline-block break-all underline"
                href={`mailto:${profile.contactEmail}`}
              >
                {profile.contactEmail}
              </a>
            ) : null}
            <p className="mt-5 text-sm leading-6 text-slate-500">
              Ask about availability, place an order, or request an appointment through WhatsApp.
              Final details are confirmed in the conversation.
            </p>
          </div>
        </div>
      </section>
      <div className="mx-auto max-w-6xl space-y-12 px-5 py-10">
        <form
          className="flex flex-wrap gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            setQuery(search);
            setProductPage(1);
            setServicePage(1);
          }}
        >
          <label className="relative min-w-48 flex-1">
            <span className="sr-only">Search products and services</span>
            <Search className="absolute left-4 top-3.5 h-5 w-5 text-slate-400" />
            <input
              className="w-full rounded-lg border bg-white py-3 pl-12 pr-4"
              placeholder="Search products, colours, sizes or services"
              maxLength={120}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <button className={button} disabled={loading} type="submit">
            Search
          </button>
        </form>
        {loading ? (
          <p role="status" className="text-sm text-slate-500">
            Updating availability...
          </p>
        ) : null}
        {profile.businessType !== "SERVICES" ? (
          <section>
            <h2 className="mb-6 text-2xl font-semibold">Products</h2>
            {!data.products.length ? (
              <p className="rounded-xl border bg-white p-8 text-slate-600">
                No products found. Contact us about what you need.
              </p>
            ) : (
              <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                {data.products.map((product) => (
                  <article
                    key={product.id}
                    className="flex flex-col overflow-hidden rounded-2xl border bg-white"
                  >
                    <div className="flex aspect-[4/3] items-center justify-center bg-slate-100">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      {product.image?.url.startsWith("https://") ? (
                        <img
                          src={product.image.url}
                          alt={product.image.alt ?? product.name}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <Package className="h-12 w-12 text-slate-300" />
                      )}
                    </div>
                    <div className="flex flex-1 flex-col p-5">
                      <h3 className="text-lg font-semibold">{product.name}</h3>
                      <p className="mt-1 text-sm text-slate-500">
                        {[product.color, product.size, product.sku].filter(Boolean).join(" · ")}
                      </p>
                      <p className="mt-3 line-clamp-3 text-sm leading-6 text-slate-600">
                        {product.description}
                      </p>
                      <p className="mt-4 text-xl font-semibold">
                        {price(product.price, product.currency)}
                      </p>
                      <p
                        className={`mb-5 mt-2 text-sm ${product.inStock ? "text-emerald-700" : "text-amber-700"}`}
                      >
                        {product.inStock
                          ? product.stockQuantity === null
                            ? "In stock"
                            : `${product.stockQuantity} available`
                          : "Out of stock"}
                      </p>
                      <div className="mt-auto">
                        {contactLink(
                          `Hi, I would like ${product.inStock ? "to order" : "to ask about restocking"}: ${[product.name, product.color, product.size, product.sku ? `SKU ${product.sku}` : ""].filter(Boolean).join(" / ")}. Please confirm current price and availability.`,
                          product.inStock ? "Order on WhatsApp" : "Ask about availability"
                        )}
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3 text-sm">
              <button
                disabled={loading || productPage <= 1}
                className="rounded-lg border bg-white px-4 py-2 disabled:opacity-40"
                onClick={() => setProductPage((value) => value - 1)}
              >
                Previous products
              </button>
              <span>{data.pagination.productsTotal} products</span>
              <button
                disabled={
                  loading || productPage * data.pagination.pageSize >= data.pagination.productsTotal
                }
                className="rounded-lg border bg-white px-4 py-2 disabled:opacity-40"
                onClick={() => setProductPage((value) => value + 1)}
              >
                Next products
              </button>
            </div>
          </section>
        ) : null}
        {profile.businessType !== "RETAIL" ? (
          <section>
            <h2 className="mb-6 text-2xl font-semibold">Services & appointments</h2>
            {!data.services.length ? (
              <p className="rounded-xl border bg-white p-8 text-slate-600">
                No services found. Contact us to discuss your requirements.
              </p>
            ) : (
              <div className="grid gap-5 md:grid-cols-2">
                {data.services.map((service) => (
                  <article
                    key={service.id}
                    className="flex flex-col rounded-2xl border bg-white p-6"
                  >
                    <CalendarDays className="h-7 w-7 text-slate-400" />
                    <h3 className="mt-4 text-lg font-semibold">{service.name}</h3>
                    <p className="mt-3 text-sm leading-6 text-slate-600">{service.description}</p>
                    <p className="mb-5 mt-4 font-medium">
                      {service.durationMinutes} minutes ·{" "}
                      {service.price === null
                        ? "Contact for pricing"
                        : price(service.price, service.currency)}
                    </p>
                    <div className="mt-auto">
                      {contactLink(
                        `Hi, I would like to book ${service.name} (${service.durationMinutes} minutes). Please show available dates and times.`,
                        "Request a booking"
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3 text-sm">
              <button
                disabled={loading || servicePage <= 1}
                className="rounded-lg border bg-white px-4 py-2 disabled:opacity-40"
                onClick={() => setServicePage((value) => value - 1)}
              >
                Previous services
              </button>
              <span>{data.pagination.servicesTotal} services</span>
              <button
                disabled={
                  loading || servicePage * data.pagination.pageSize >= data.pagination.servicesTotal
                }
                className="rounded-lg border bg-white px-4 py-2 disabled:opacity-40"
                onClick={() => setServicePage((value) => value + 1)}
              >
                Next services
              </button>
            </div>
          </section>
        ) : null}
        {profile.policies ? (
          <section className="rounded-2xl border bg-white p-7">
            <h2 className="text-xl font-semibold">Good to know</h2>
            <p className="mt-4 whitespace-pre-line text-base leading-7 text-slate-600">
              {profile.policies}
            </p>
          </section>
        ) : null}
      </div>
      <footer className="border-t bg-white px-5 py-7 text-center text-sm text-slate-500">
        {profile.displayName} · Powered by NovaChat
      </footer>
    </main>
  );
}
