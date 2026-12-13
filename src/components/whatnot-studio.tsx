"use client";
import { useState, useEffect, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  RefreshCw,
  Package,
  CalendarDays,
  Truck,
  Settings2,
  ExternalLink,
} from "lucide-react";
import {
  runWhatnot,
  whatnotDashboard,
  whatnotOrder,
  type Command,
  type Dashboard,
} from "@/app/admin/whatnot";
import type { Details } from "@/lib/whatnot/fulfillment";
import { ready } from "@/lib/whatnot/ready";
import { money, type Product } from "@/lib/types";
import type { InventoryProduct } from "./product-table";
import "./whatnot.css";

const tabs = [
  ["Listings", Package],
  ["Orders", Truck],
  ["Shows", CalendarDays],
  ["Auto-list", Settings2],
] as const;
type View = (typeof tabs)[number][0];
const when = (date?: string | null) =>
  date
    ? new Date(date).toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "Not yet";
type Run = (action: Command, confirm?: string) => void;
const primary = "button primary compact";
const secondary = "button secondary compact";

export function WhatnotStudio({
  products,
  edit,
  initial = "Listings",
}: {
  products: InventoryProduct[];
  edit: (p: InventoryProduct) => void;
  initial?: View;
}) {
  const router = useRouter();
  const [view, setView] = useState<View>(initial);
  const [data, setData] = useState<Dashboard>();
  const [detail, setDetail] = useState<Details>();
  const [busy, setBusy] = useState(true);
  const lock = useRef(false);
  const [result, setResult] = useState<{ ok: boolean; message: string }>();
  const [search, setSearch] = useState("");
  const load = useCallback(
    async (action?: Command, quiet = false) => {
      if (lock.current) return;
      lock.current = true;
      if (!quiet) {
        setBusy(true);
        setResult(undefined);
      }
      try {
        if (action) {
          const response = await runWhatnot(action);
          if (!response.ok || !quiet) setResult(response);
          router.refresh();
        }
        const state = await whatnotDashboard();
        if (state.data) setData(state.data);
        else
          setResult({
            ok: false,
            message: state.error || "Refresh Seller Studio.",
          });
      } catch {
        setResult({
          ok: false,
          message: "Couldn’t refresh Whatnot. Check your sign-in and retry.",
        });
      } finally {
        lock.current = false;
        setBusy(false);
      }
    },
    [router],
  );
  useEffect(() => {
    void load({ kind: "refresh" }, true);
    const timer = setInterval(() => {
      if (document.visibilityState === "visible")
        void load({ kind: "refresh" }, true);
    }, 60000);
    return () => clearInterval(timer);
  }, [load]);
  async function details(id: string, keepMessage = false) {
    setBusy(true);
    if (!keepMessage) setResult(undefined);
    try {
      const state = await whatnotOrder(id);
      setDetail(state.data);
      if (state.error) setResult({ ok: false, message: state.error });
    } catch {
      setResult({
        ok: false,
        message: "Couldn’t load shipment details. Try again.",
      });
    } finally {
      setBusy(false);
    }
  }
  const run: Run = async (action, question) => {
    if (lock.current || busy || (question && !window.confirm(question))) return;
    await load(action);
    if (action.kind === "label" || action.kind === "track")
      await details(action.order, true);
  };
  const linked = new Map(data?.links.map((l) => [l.product_id, l]));
  const eligible = products.filter(
    (p) =>
      p.active &&
      p.stock &&
      linked.get(p.id)?.published &&
      !linked.get(p.id)?.problem,
  );
  return (
    <section className="studio-panel wn" aria-label="Whatnot seller tools">
      <div className="wn-header">
        <div>
          <strong>{data ? "@" + data.username : "Whatnot Seller Hub"}</strong>
          <div className="wn-meta">
            {data
              ? data.links.length +
                " linked · Orders checked " +
                when(data.ordersAt)
              : busy
                ? "Checking your connection…"
                : "Connection needs attention"}
          </div>
        </div>
        <button
          className={secondary}
          disabled={busy}
          onClick={() => run({ kind: "refresh" })}
        >
          <RefreshCw size={15} />
          {busy ? "Checking…" : "Sync now"}
        </button>
      </div>
      <nav aria-label="Whatnot sections">
        {tabs.map(([name, Icon]) => (
          <button
            key={name}
            aria-pressed={view === name}
            onClick={() => {
              setView(name);
              setResult(undefined);
              setDetail(undefined);
            }}
          >
            <Icon size={16} />
            {name}
          </button>
        ))}
      </nav>
      {result && (
        <p
          className={"notice " + (result.ok ? "success" : "error")}
          role={result.ok ? "status" : "alert"}
        >
          {result.message}
        </p>
      )}
      {data?.warnings.map((w) => (
        <p key={w} className="notice error" role="alert">
          {w}
        </p>
      ))}
      {data && (
        <fieldset disabled={busy}>
          {view === "Listings" && (
            <>
              <div className="wn-row">
                <div className="wn-main">
                  <h2>Shared inventory</h2>
                  <p>
                    Website prices apply to linked listings. Both stores share
                    available stock. Archiving sets Whatnot stock to zero.
                  </p>
                </div>
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  aria-label="Search listings"
                  placeholder="Find a product"
                />
              </div>
              {products
                .filter((p) => p.active || linked.has(p.id))
                .filter((p) =>
                  p.name.toLowerCase().includes(search.toLowerCase()),
                )
                .map(({ delete_version, ...p }) => {
                  const l = linked.get(p.id);
                  return (
                    <div className="wn-item" key={p.id}>
                      <div className="wn-row">
                        <img
                          className="wn-thumb"
                          src={p.image_url}
                          alt=""
                          loading="lazy"
                        />
                        <div className="wn-main">
                          <strong>{p.name}</strong>
                          <p>
                            {money(p.price_cents)} · {p.stock} available ·{" "}
                            {p.category}
                          </p>
                          {l && (
                            <small>
                              {!p.active
                                ? "Archived"
                                : l.published
                                  ? "Linked"
                                  : "Pending publication"}
                              {l.remote_id ? " #" + l.remote_id : ""} · Last
                              check {when(l.checked_at)}
                              {l.published
                                ? " · Whatnot stock " + l.last_qty
                                : ""}
                            </small>
                          )}
                        </div>
                        <button className="wn-text" onClick={() => edit(p)}>
                          Edit price & stock
                        </button>
                        {l && (
                          <button
                            className={secondary}
                            onClick={() => run({ kind: "sync", product: p.id })}
                          >
                            {l.problem ? "Retry sync" : "Sync"}
                          </button>
                        )}
                      </div>
                      {l?.problem && (
                        <p className="notice error">{l.problem}</p>
                      )}
                      {l &&
                        (!l.remote_id ||
                          (!p.active && l.last_qty === 0 && !l.problem)) && (
                          <button
                            className="wn-text"
                            onClick={() =>
                              run(
                                { kind: "unlink", product: p.id },
                                "Stop Whatnot sync for " +
                                  p.name +
                                  "? This leaves any Whatnot product in place.",
                              )
                            }
                          >
                            {l.remote_id
                              ? "Unlink archived listing"
                              : "Cancel pending listing"}
                          </button>
                        )}
                      {!l && <ListingTools product={p} data={data} run={run} />}
                    </div>
                  );
                })}
              {!products.some(
                (p) =>
                  (p.active || linked.has(p.id)) &&
                  p.name.toLowerCase().includes(search.toLowerCase()),
              ) && <p>No matching products.</p>}
            </>
          )}
          {view === "Auto-list" && (
            <form
              key={JSON.stringify(data.settings)}
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                const get = (key: string) => String(f.get(key) || "") || null;
                run(
                  {
                    kind: "profiles",
                    Diecast: get("Diecast"),
                    Pokémon: get("Pokémon"),
                  },
                  "Use these settings for future website publications? Enabled categories will publish automatically to Whatnot at your website price.",
                );
              }}
            >
              <h2>Automatically list new products</h2>
              <p>
                Choose a shipping profile for each category you want to sell on
                Whatnot. New products and published drafts will appear as Buy It
                Now listings with your photo, description, price and stock.
                Check “Website only” on a product to skip automatic listing.
                Existing listings stay as they are.
              </p>
              <p>
                Use a profile that fits the packed items. Leave a category off
                if weights vary and publish individual products from Listings.
              </p>
              <div className="wn-row">
                {["Diecast", "Pokémon"].map((c) => (
                  <label key={c}>
                    {c === "Diecast" ? "Diecast cars" : "Pokémon cards"}
                    <Profiles
                      name={c}
                      data={data}
                      selected={data.settings[c]}
                      off="Off"
                    />
                  </label>
                ))}
              </div>
              <ProfileHelp data={data} />
              <button className={primary}>Save auto-list settings</button>
            </form>
          )}
          {view === "Shows" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const fields = new FormData(e.currentTarget),
                  product = String(fields.get("product")),
                  show = String(fields.get("show"));
                run(
                  { kind: "show", product, show },
                  "Add " +
                    eligible.find((p) => p.id === product)?.name +
                    " to " +
                    data.shows.find((s) => s.id === show)?.title +
                    "? This keeps the current sale format.",
                );
              }}
            >
              <h2>Upcoming shows</h2>
              <p>
                Add a linked product without removing it from any other show.
              </p>
              {!data.shows.length ? (
                <p className="notice">
                  No upcoming shows found. Schedule one in Whatnot, then sync
                  again.
                </p>
              ) : !eligible.length ? (
                <p className="notice">
                  Link or publish an in-stock product in Listings first.
                </p>
              ) : (
                <>
                  <div className="wn-row">
                    <label>
                      Show
                      <select name="show" required defaultValue="">
                        <option value="">Choose a show</option>
                        {data.shows.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.title} · {when(s.scheduled_start_at)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Product
                      <select name="product" required defaultValue="">
                        <option value="">Choose a product</option>
                        {eligible.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} · {money(p.price_cents)}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <button className={primary}>Add to show</button>
                </>
              )}
            </form>
          )}
          {view === "Orders" &&
            (detail ? (
              <>
                <div className="wn-row">
                  <button
                    className="wn-text"
                    onClick={() => setDetail(undefined)}
                  >
                    ← All orders
                  </button>
                  <button
                    className={secondary}
                    onClick={() => details(detail.order.id)}
                  >
                    Refresh order
                  </button>
                </div>
                <OrderView detail={detail} run={run} />
              </>
            ) : (
              <>
                <h2>Whatnot orders</h2>
                <p>
                  Whatnot handles payments. Open an order to check items, labels
                  and tracking.
                </p>
                {!data.orders.length && (
                  <p className="notice">No orders imported yet.</p>
                )}
                {data.orders.map((o) => (
                  <div className="wn-item wn-row" key={o.id}>
                    <div className="wn-main">
                      <strong>#{o.id}</strong>
                      <p>
                        {when(o.ordered_at)} · {o.status.replaceAll("_", " ")}
                      </p>
                    </div>
                    <strong>
                      {o.currency === "USD"
                        ? money(Math.round(Number(o.total) * 100))
                        : o.currency + " " + o.total}
                    </strong>
                    <button className={secondary} onClick={() => details(o.id)}>
                      View order
                    </button>
                  </div>
                ))}
                {data.more && data.orders.length < 500 && (
                  <button
                    className={secondary}
                    onClick={() => run({ kind: "older" })}
                  >
                    Import older orders
                  </button>
                )}
              </>
            ))}
        </fieldset>
      )}
      <footer>
        Checks every minute while this tab is visible and about every 15 minutes
        in the background. Storefront visits also trigger stock checks.
      </footer>
    </section>
  );
}

function Profiles({
  data,
  name,
  off,
  selected,
}: {
  data: Dashboard;
  name: string;
  off?: string;
  selected?: string;
}) {
  return (
    <select name={name} defaultValue={selected || ""} required={!off}>
      <option value="">{off || "Choose a shipping profile"}</option>
      {data.profiles.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name || "Profile #" + s.id}
          {s.weight
            ? " · " +
              s.weight.value +
              " " +
              ({ ounce: "oz", pound: "lb", gram: "g", kilogram: "kg" }[
                s.weight.unit
              ] ?? s.weight.unit)
            : ""}
        </option>
      ))}
      {selected && !data.profiles.some((s) => s.id === selected) && (
        <option value={selected}>Profile #{selected}</option>
      )}
    </select>
  );
}
function ProfileHelp({ data }: { data: Dashboard }) {
  return !data.profiles.length ? (
    <p className="notice">
      Create a shipping profile in Whatnot Seller Hub, then select Sync now to
      load it here.
    </p>
  ) : null;
}

function ListingTools({
  product: p,
  data,
  run,
}: {
  product: Product;
  data: Dashboard;
  run: Run;
}) {
  const [mode, setMode] = useState<"new" | "existing" | null>(null);
  if (!mode)
    return (
      <div className="wn-row wn-options">
        <button
          className={secondary}
          disabled={!p.stock}
          onClick={() => setMode("new")}
        >
          List on Whatnot
        </button>
        {data.remote.length > 0 && (
          <button className="wn-text" onClick={() => setMode("existing")}>
            Link existing listing
          </button>
        )}
      </div>
    );
  return (
    <form
      className="wn-options"
      onSubmit={(e) => {
        e.preventDefault();
        const fields = new FormData(e.currentTarget);
        if (mode === "new")
          run(
            {
              kind: "publish",
              product: p.id,
              profile: String(fields.get("profile")),
            },
            "Publish " +
              p.name +
              " on Whatnot as Buy It Now for " +
              money(p.price_cents) +
              " each, quantity " +
              p.stock +
              "? Check for existing listings first.",
          );
        else {
          const remote = String(fields.get("remote"));
          run(
            { kind: "link", product: p.id, remote },
            "Link " +
              p.name +
              " to " +
              data.remote.find((r) => r.id === remote)?.title +
              "? These listings will share stock and use the website price.",
          );
        }
      }}
    >
      {mode === "new" ? (
        <>
          <p>
            Buy It Now ·{" "}
            {p.category === "Diecast" ? "Diecast Cars" : "Pokémon Cards"}
          </p>
          <ProfileHelp data={data} />
        </>
      ) : (
        <p>
          Choose a single-variant Buy It Now listing with the same price and
          quantity.
        </p>
      )}
      <div className="wn-row">
        {mode === "new" ? (
          <label>
            Packed shipping profile
            <Profiles
              name="profile"
              data={data}
              selected={data.settings[p.category]}
            />
          </label>
        ) : (
          <label>
            Whatnot listing
            <select name="remote" required defaultValue="">
              <option value="">Choose a listing</option>
              {data.remote.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.title} · #{r.id}
                </option>
              ))}
            </select>
          </label>
        )}
        <button className={primary}>
          {mode === "new" ? "Publish listing" : "Link listing"}
        </button>
        <button type="button" className="wn-text" onClick={() => setMode(null)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function OrderView({ detail, run }: { detail: Details; run: Run }) {
  const { order, items, shipments } = detail;
  return (
    <>
      <h2>Order #{order.id}</h2>
      <p>
        {order.status.replaceAll("_", " ")} · {when(order.created_at)} ·{" "}
        {order.amounts.total.currency} {order.amounts.total.amount}
      </p>
      {items.map((i) => (
        <div className="wn-item" key={i.id}>
          <strong>
            {i.quantity} × {i.purchased_item?.title || "Item #" + i.id}
          </strong>
          <p>
            {i.unit_price.currency} {i.unit_price.amount} each{" "}
            {i.shipment_id && " · Shipment #" + i.shipment_id}
          </p>
        </div>
      ))}
      {!shipments.length && <p>No shipment assigned by Whatnot yet.</p>}
      {shipments.map((s) => (
        <div className="wn-item" key={s.id}>
          <div className="wn-row">
            <strong>
              Shipment #{s.id} · {s.status.replaceAll("_", " ")}
            </strong>
            {s.url && (
              <a
                className="wn-text"
                target="_blank"
                rel="noopener noreferrer"
                href={s.url}
              >
                Seller Hub <ExternalLink size={13} />
              </a>
            )}
          </div>
          {s.tracking?.tracking_code && (
            <p>
              {s.tracking.carrier} · {s.tracking.tracking_code}
            </p>
          )}
          {s.required_actions.length > 0 && (
            <p className="notice">
              Resolve in Seller Hub ·{" "}
              {s.required_actions.join(", ").replaceAll("_", " ")}
            </p>
          )}
          {s.documents?.label_url ? (
            <a
              className={secondary}
              target="_blank"
              rel="noopener noreferrer"
              href={s.documents.label_url}
            >
              Open shipping label
            </a>
          ) : s.request && !s.tracking?.tracking_code ? (
            <p className="notice">
              Request recorded. Refresh for updates or check Seller Hub.
            </p>
          ) : null}
          {ready(s, order.status) && (
            <>
              <p>
                Whatnot uses the saved package settings for the entire shipment.
                Review the package in Seller Hub before requesting postage.
              </p>
              <button
                className={primary}
                onClick={() =>
                  run(
                    { kind: "label", order: order.id, shipment: s.id },
                    "Request a label for the entire shipment #" +
                      s.id +
                      "? Whatnot may charge postage" +
                      (s.seller_paid_shipping_cost
                        ? " (" +
                          s.seller_paid_shipping_cost.currency +
                          " " +
                          s.seller_paid_shipping_cost.amount +
                          ")"
                        : " based on saved settings") +
                      ".",
                  )
                }
              >
                Request shipping label
              </button>
              <details>
                <summary>Use your own label</summary>
                <p>
                  For Whatnot accounts eligible to ship with their own labels.
                </p>
                <form
                  className="wn-row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const values = new FormData(e.currentTarget);
                    const carrier = String(values.get("carrier")) as
                        "usps" | "ups" | "fedex" | "dhl",
                      code = String(values.get("tracking")).trim();
                    run(
                      {
                        kind: "track",
                        order: order.id,
                        shipment: s.id,
                        carrier,
                        code,
                      },
                      "Submit " +
                        carrier.toUpperCase() +
                        " tracking " +
                        code +
                        " for shipment #" +
                        s.id +
                        "?",
                    );
                  }}
                >
                  <label>
                    Carrier
                    <select name="carrier">
                      <option value="usps">USPS</option>
                      <option value="ups">UPS</option>
                      <option value="fedex">FedEx</option>
                      <option value="dhl">DHL</option>
                    </select>
                  </label>
                  <label>
                    Tracking number
                    <input
                      name="tracking"
                      required
                      minLength={5}
                      maxLength={80}
                    />
                  </label>
                  <button className={secondary}>Submit tracking</button>
                </form>
              </details>
            </>
          )}
        </div>
      ))}
    </>
  );
}
