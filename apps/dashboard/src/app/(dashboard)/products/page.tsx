"use client";
import { PageTitle } from "@/components/dashboard/page-title";

import * as React from "react";
import { motion } from "framer-motion";
import { Boxes, ImageIcon, PackagePlus, Pencil, RefreshCw, Search, Trash2 } from "lucide-react";
import { Badge, Button, Skeleton } from "@novachat/ui";
import { useAuth } from "@/components/auth/auth-provider";
import { EmptyState } from "@/components/dashboard/empty-state";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { StockHistory } from "@/components/dashboard/stock-history";

type Product = {
  id: string;
  categoryId: string | null;
  category: { id: string; name: string; slug: string } | null;
  sku: string | null;
  color: string | null;
  size: string | null;
  name: string;
  description: string | null;
  price: number;
  currency: "USD" | "LKR" | "INR" | "EUR" | "GBP";
  stockQuantity: number;
  status: "DRAFT" | "ACTIVE" | "OUT_OF_STOCK" | "ARCHIVED";
  isActive: boolean;
  images: Array<{ id: string; url: string; alt: string | null; position: number }>;
  updatedAt: string;
};

type Category = { id: string; name: string; slug: string };
type PaginatedResult<T> = { items: T[]; pagination: { total: number } };

const emptyForm = {
  name: "",
  sku: "",
  color: "",
  size: "",
  categoryName: "",
  description: "",
  price: "0",
  currency: "LKR",
  stockQuantity: "0",
  imageUrl: ""
};

function money(product: Product) {
  return `${product.currency} ${product.price.toLocaleString(undefined, { minimumFractionDigits: 2 })}`;
}

function productStatusVariant(status: Product["status"]) {
  if (status === "ACTIVE") return "success";
  if (status === "OUT_OF_STOCK") return "warning";
  return "neutral";
}

export default function ProductsPage() {
  const { activeTenant } = useAuth();
  return <TenantProducts key={activeTenant?.id ?? "no-tenant"} />;
}
function TenantProducts() {
  const { activeTenant, user, hasPermission } = useAuth();
  const tenantId = activeTenant?.id;
  const canManage = Boolean(user?.isSuperAdmin || (activeTenant?.role !== "VIEWER" && hasPermission("commerce.manage")));
  const [products, setProducts] = React.useState<Product[]>([]);
  const [categories, setCategories] = React.useState<Category[]>([]);
  const [query, setQuery] = React.useState("");
  const [status, setStatus] = React.useState("ACTIVE");
  const [form, setForm] = React.useState(emptyForm);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [message, setMessage] = React.useState<string | null>(null);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editingStock, setEditingStock] = React.useState<number | null>(null);
  const [stockReason, setStockReason] = React.useState("");
  const [historyProduct, setHistoryProduct] = React.useState<{ id: string; name: string } | null>(null);

  const loadProducts = React.useCallback(async () => {
    if (!tenantId) {
      setMessage("Tenant/business not selected. Please select or create a business first.");
      setLoading(false);
      return;
    }

    setLoading(true);
    const params = new URLSearchParams({
      page: "1",
      pageSize: "50",
      sortBy: "createdAt",
      sortDirection: "desc"
    });
    if (query.trim()) params.set("search", query.trim());
    if (status !== "ALL") params.set("status", status);

    try {
      const [productResult, categoryResult] = await Promise.all([
        apiClient.get<PaginatedResult<Product>>(`/products?${params.toString()}`, { tenantId }),
        apiClient.get<Category[]>("/product-categories", { tenantId })
      ]);
      setProducts(productResult.items);
      setCategories(categoryResult);
      setMessage(null);
    } catch (error) {
      setMessage(error instanceof ApiClientError ? error.message : "Could not load products.");
    } finally {
      setLoading(false);
    }
  }, [query, status, tenantId]);

  React.useEffect(() => {
    void loadProducts();
  }, [loadProducts]);

  async function createProduct(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!tenantId || !canManage || saving) return;
    setSaving(true);

    try {
      const save = editingId ? apiClient.patch : apiClient.post;
      await save(
        editingId ? `/products/${editingId}` : "/products",
        {
          name: form.name,
          sku: form.sku || undefined,
          color: form.color || null,
          size: form.size || null,
          categoryName: form.categoryName || undefined,
          description: form.description || undefined,
          price: Number(form.price),
          currency: form.currency,
          stockQuantity: Number(form.stockQuantity),
          ...(editingId ? { expectedStockQuantity: editingStock, stockReason: stockReason.trim() || undefined } : {}),
          status: Number(form.stockQuantity) > 0 ? "ACTIVE" : "OUT_OF_STOCK",
          isActive: true,
          ...(!editingId || form.imageUrl !== (products.find(product => product.id === editingId)?.images[0]?.url ?? "") ? {
            images: [...(form.imageUrl ? [{ url: form.imageUrl, alt: form.name, position: 0 }] : []), ...(editingId ? (products.find(product => product.id === editingId)?.images.slice(1) ?? []).map(image => ({ url: image.url, alt: image.alt ?? undefined, position: image.position })) : [])]
          } : {})
        },
        { tenantId }
      );
      setForm(emptyForm);
      setEditingId(null);
      setMessage("Product saved.");
      await loadProducts();
    } catch (error) {
      setMessage(error instanceof ApiClientError ? error.message : "Could not save product.");
    } finally {
      setSaving(false);
    }
  }

  async function archiveProduct(productId: string) {
    if (!tenantId || !canManage || saving) return;
    setSaving(true);
    try { await apiClient.delete(`/products/${productId}`, { tenantId }); await loadProducts(); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Could not archive product."); }
    finally { setSaving(false); }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-end">
        <div>
          <div className="inline-flex rounded-full border bg-card px-2.5 py-1 text-xs text-muted-foreground">
            Commerce / Catalog
          </div>
          <PageTitle className="mt-3 text-2xl font-semibold tracking-tight">Products</PageTitle>
          <p className="mt-1 text-sm text-muted-foreground">
            Manage the catalog AI and agents use for chat-assisted selling.
          </p>
        </div>
        <Button type="button" variant="outline" onClick={() => void loadProducts()}>
          <RefreshCw className="h-4 w-4" />
          Refresh
        </Button>
      </div>

      {message ? <div className="rounded-lg border bg-card px-4 py-3 text-sm">{message}</div> : null}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
        <section className="rounded-lg border bg-card shadow-sm">
          <div className="flex flex-col gap-3 border-b p-4 lg:flex-row lg:items-center lg:justify-between">
            <label className="relative block w-full max-w-lg">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search products, SKU, description"
                className="h-10 w-full rounded-md border bg-background pl-9 pr-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </label>
            <select
              value={status}
              onChange={(event) => setStatus(event.target.value)}
              className="h-10 rounded-md border bg-background px-3 text-sm"
              aria-label="Filter products by status"
            >
              <option value="ACTIVE">Active</option>
              <option value="OUT_OF_STOCK">Out of stock</option>
              <option value="DRAFT">Draft</option>
              <option value="ALL">All products</option>
            </select>
          </div>

          <div className="divide-y">
            {loading ? (
              Array.from({ length: 5 }).map((_, index) => (
                <div key={index} className="flex items-center gap-4 p-4">
                  <Skeleton className="h-12 w-12 rounded-lg" />
                  <div className="flex-1 space-y-2">
                    <Skeleton className="h-4 w-48" />
                    <Skeleton className="h-3 w-72" />
                  </div>
                  <Skeleton className="h-8 w-24" />
                </div>
              ))
            ) : products.length ? (
              products.map((product) => (
                <motion.div
                  key={product.id}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="grid gap-3 p-4 lg:grid-cols-[56px_minmax(0,1fr)_120px_120px_90px]"
                >
                  <div className="flex h-12 w-12 items-center justify-center overflow-hidden rounded-lg border bg-muted">
                    {product.images[0]?.url ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={product.images[0].url} alt={product.images[0].alt ?? product.name} className="h-full w-full object-cover" />
                    ) : (
                      <ImageIcon className="h-5 w-5 text-muted-foreground" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <p className="truncate font-semibold">{product.name}</p>
                    <p className="truncate text-sm text-muted-foreground">
                      {product.sku ?? "No SKU"} · {product.category?.name ?? "Uncategorized"}
                    </p>
                    <p className="text-sm text-muted-foreground">{[product.color, product.size].filter(Boolean).join(" / ")}</p>
                  </div>
                  <div className="text-sm">
                    <p className="font-semibold">{money(product)}</p>
                    <p className="text-muted-foreground">Price</p>
                  </div>
                  <div className="text-sm">
                    <p className="font-semibold">{product.stockQuantity}</p>
                    <button type="button" className="text-muted-foreground underline" onClick={() => setHistoryProduct({ id: product.id, name: product.name })}>Stock history</button>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <Badge variant={productStatusVariant(product.status)}>{product.status}</Badge>
                    <Button type="button" size="icon" variant="ghost" disabled={!canManage || saving} aria-label={`Edit ${product.name}`} onClick={() => { setEditingId(product.id); setEditingStock(product.stockQuantity); setStockReason(""); setForm({ name: product.name, sku: product.sku ?? "", color: product.color ?? "", size: product.size ?? "", categoryName: product.category?.name ?? "", description: product.description ?? "", price: String(product.price), currency: product.currency, stockQuantity: String(product.stockQuantity), imageUrl: product.images[0]?.url ?? "" }); }}><Pencil className="h-4 w-4" /></Button>
                    <Button type="button" size="icon" variant="ghost" disabled={!canManage || saving} onClick={() => void archiveProduct(product.id)} aria-label="Archive product">
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </motion.div>
              ))
            ) : (
              <div className="p-8">
                <EmptyState icon={Boxes} title="No products found" description="Create the first sellable item for this tenant catalog." />
              </div>
            )}
          </div>
        </section>

        <aside className="space-y-4">
          <form onSubmit={createProduct} className="rounded-lg border bg-card p-4 shadow-sm">
            <div className="flex items-center gap-2">
              <PackagePlus className="h-4 w-4 text-muted-foreground" />
              <h2 className="text-sm font-semibold">{editingId ? "Edit product / stock" : "Add product"}</h2>
            </div>
            <fieldset disabled={!canManage || saving} className="mt-4 space-y-3">
              <p className="text-sm text-muted-foreground">Use one record and unique SKU per size/colour combination so each has its own price and stock.</p>
              <input required value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="Product name" className="h-10 w-full rounded-md border bg-background px-3 text-sm" />
              <input value={form.sku} onChange={(event) => setForm({ ...form, sku: event.target.value })} placeholder="SKU" className="h-10 w-full rounded-md border bg-background px-3 text-sm" />
              <div className="grid grid-cols-2 gap-2"><input aria-label="Colour" maxLength={60} value={form.color} onChange={event => setForm({ ...form, color: event.target.value })} placeholder="Colour (Black)" className="h-10 min-w-0 rounded-md border bg-background px-3 text-sm" /><input aria-label="Size" maxLength={40} value={form.size} onChange={event => setForm({ ...form, size: event.target.value })} placeholder="Size (L)" className="h-10 min-w-0 rounded-md border bg-background px-3 text-sm" /></div>
              <input list="categories" value={form.categoryName} onChange={(event) => setForm({ ...form, categoryName: event.target.value })} placeholder="Category" className="h-10 w-full rounded-md border bg-background px-3 text-sm" />
              <datalist id="categories">
                {categories.map((category) => <option key={category.id} value={category.name} />)}
              </datalist>
              <textarea value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} placeholder="Short description" className="min-h-20 w-full rounded-md border bg-background p-3 text-sm" />
              <div className="grid grid-cols-2 gap-2">
                <input type="number" min="0" step="0.01" value={form.price} onChange={(event) => setForm({ ...form, price: event.target.value })} placeholder="Price" className="h-10 rounded-md border bg-background px-3 text-sm" />
                <select value={form.currency} onChange={(event) => setForm({ ...form, currency: event.target.value })} className="h-10 rounded-md border bg-background px-3 text-sm" aria-label="Currency">
                  <option value="LKR">LKR</option>
                  <option value="USD">USD</option>
                  <option value="INR">INR</option>
                  <option value="EUR">EUR</option>
                  <option value="GBP">GBP</option>
                </select>
              </div>
              <input type="number" min="0" value={form.stockQuantity} onChange={(event) => setForm({ ...form, stockQuantity: event.target.value })} placeholder="Stock quantity" className="h-10 w-full rounded-md border bg-background px-3 text-sm" />
              {editingId && Number(form.stockQuantity) !== editingStock ? <input required maxLength={500} aria-label="Reason for changing stock" value={stockReason} onChange={event => setStockReason(event.target.value)} placeholder="Reason for changing stock" className="h-10 w-full rounded-md border bg-background px-3 text-sm" /> : null}
              <input value={form.imageUrl} onChange={(event) => setForm({ ...form, imageUrl: event.target.value })} placeholder="Image URL" className="h-10 w-full rounded-md border bg-background px-3 text-sm" />
              <Button type="submit" className="w-full" disabled={saving}>{saving ? "Saving..." : "Save product"}</Button>
              {editingId ? <Button type="button" variant="outline" className="w-full" onClick={() => { setEditingId(null); setForm(emptyForm); }}>Cancel editing</Button> : null}
            </fieldset>
          </form>
          {historyProduct && tenantId ? <StockHistory key={historyProduct.id} productId={historyProduct.id} name={historyProduct.name} tenantId={tenantId} canManage={canManage} onAdjusted={loadProducts} /> : null}
        </aside>
      </div>
    </div>
  );
}
