"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Archive, LockKeyhole, Pencil, Trash2 } from "lucide-react";
import { deleteProducts } from "@/app/admin/actions";
import { money, type Product } from "@/lib/types";
import { Modal, ProductImage } from "./store";

// Preview listings have no order history or database timestamps.
export type InventoryProduct = Product & {
  delete_version?: string | null;
  skip_whatnot?: boolean;
  whatnot_linked?: boolean;
};

export function ProductTable({
  products,
  demo,
  edit,
  archive,
}: {
  products: InventoryProduct[];
  demo: boolean;
  edit: (product: InventoryProduct) => void;
  archive: (product: Product) => void;
}) {
  const router = useRouter();
  const [filter, setFilter] = useState("");
  const [checked, setChecked] = useState<string[]>([]);
  const [confirming, setConfirming] = useState<InventoryProduct[]>([]);
  const [deleting, setDeleting] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const visible = products.filter((p) =>
    p.name.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const eligible = visible.filter((p) => !demo && p.delete_version);
  const selected = eligible.filter((p) => checked.includes(p.id));
  const allSelected =
    selected.length > 0 && selected.length === eligible.length;

  async function confirmDelete() {
    if (demo || deleting || !confirming.length) return;
    const targets = confirming.map(({ id, delete_version }) => ({
      id,
      version: delete_version,
    }));
    setConfirming([]);
    setDeleting(true);
    setNotice("");
    setError("");
    try {
      const deleted = await deleteProducts(targets);
      setChecked([]);
      if (deleted.length) {
        setNotice(
          `Deleted ${deleted.length} ${deleted.length === 1 ? "product" : "products"}.`,
        );
      }
      const skipped = targets.length - deleted.length;
      if (skipped) {
        setError(
          `Skipped ${skipped}. These listings changed, were removed, or are now linked to an order or Whatnot. Review the updated list.`,
        );
      }
    } catch {
      setError(
        "Could not confirm deletion. Check the refreshed inventory before trying again.",
      );
    } finally {
      setDeleting(false);
      router.refresh();
    }
  }

  return (
    <>
      <div className="inventory-tools">
        <input
          className="studio-search"
          aria-label="Search inventory"
          placeholder="Search your inventory…"
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value);
            setChecked([]);
          }}
        />
        {selected.length > 0 && (
          <button
            className="button compact delete-products"
            disabled={deleting}
            onClick={() => setConfirming(selected)}
          >
            <Trash2 size={16} /> Delete selected ({selected.length})
          </button>
        )}
      </div>
      {deleting && <p role="status">Deleting products…</p>}
      {notice && (
        <p className="notice success" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      <div className="table-scroll inventory-scroll">
        <table className="inventory-table">
          <thead>
            <tr>
              {!demo && (
                <th>
                  <input
                    type="checkbox"
                    aria-label="Select all deletable products shown"
                    checked={allSelected}
                    ref={(el) => {
                      if (el)
                        el.indeterminate = selected.length > 0 && !allSelected;
                    }}
                    disabled={deleting || !eligible.length}
                    onChange={() =>
                      setChecked(allSelected ? [] : eligible.map((p) => p.id))
                    }
                  />
                  <span className="select-visible">Select all eligible</span>
                </th>
              )}
              <th>Product</th>
              <th>Status</th>
              <th>Available</th>
              <th>Price</th>
              <th>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {visible.map((p) => {
              const { delete_version, ...product } = p;
              const protectedByOrder = delete_version === null;
              return (
                <tr key={p.id}>
                  {!demo && (
                    <td>
                      {protectedByOrder ? (
                        <LockKeyhole
                          size={16}
                          aria-label="Protected by order history or Whatnot"
                        />
                      ) : (
                        <input
                          type="checkbox"
                          aria-label={`Select ${p.name}`}
                          disabled={deleting || !delete_version}
                          checked={checked.includes(p.id)}
                          onChange={(e) =>
                            setChecked(
                              e.target.checked
                                ? [...checked, p.id]
                                : checked.filter((id) => id !== p.id),
                            )
                          }
                        />
                      )}
                    </td>
                  )}
                  <td>
                    <div className="inventory-product">
                      <ProductImage product={p} />
                      <div>
                        <strong>{p.name}</strong>
                        <small>
                          {p.category} · {p.condition}
                          {p.skip_whatnot &&
                            !p.whatnot_linked &&
                            " · Website only"}
                        </small>
                        {protectedByOrder && (
                          <small>
                            Order or Whatnot link. Archive to hide it.
                          </small>
                        )}
                      </div>
                    </div>
                  </td>
                  <td>
                    <span className={`status ${p.active ? "paid" : ""}`}>
                      {demo ? "Example" : p.active ? "Active" : "Draft"}
                    </span>
                  </td>
                  <td>
                    <span className={p.stock <= 2 ? "low-stock" : ""}>
                      {p.stock} in stock
                    </span>
                  </td>
                  <td>{money(p.price_cents)}</td>
                  <td>
                    <div className="row-actions">
                      <button
                        className="icon-btn"
                        onClick={() => edit(product)}
                        aria-label={`Edit ${p.name}`}
                        title="Edit product"
                        disabled={deleting}
                      >
                        <Pencil size={16} />
                      </button>
                      <button
                        className="icon-btn"
                        onClick={() => archive(product)}
                        aria-label={`Archive ${p.name}`}
                        title="Archive to drafts"
                        disabled={deleting || !p.active}
                      >
                        <Archive size={16} />
                      </button>
                      {!demo && !protectedByOrder && (
                        <button
                          className="icon-btn delete-product"
                          onClick={() => setConfirming([p])}
                          aria-label={`Delete ${p.name}`}
                          title="Delete product"
                          disabled={deleting || !delete_version}
                        >
                          <Trash2 size={17} />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {products.length > 0 && !visible.length && (
        <p className="muted">No products match your search.</p>
      )}
      <Modal
        label="Confirm permanent deletion"
        open={confirming.length > 0}
        close={() => setConfirming([])}
        className="delete-dialog"
      >
        <h2>
          {confirming.length === 1
            ? "Delete product?"
            : `Delete ${confirming.length} products?`}
        </h2>
        <p>
          This permanently removes the selected listings and all their units
          from inventory. You can’t undo this.
        </p>
        <ul>
          {confirming.map((p) => (
            <li key={p.id}>
              <strong>{p.name}</strong>
              <small>
                {money(p.price_cents)} · {p.stock} in stock · {p.slug}
              </small>
            </li>
          ))}
        </ul>
        <div className="delete-actions">
          <button
            className="button secondary"
            onClick={() => setConfirming([])}
          >
            Cancel
          </button>
          <button className="button delete-products" onClick={confirmDelete}>
            <Trash2 size={17} /> Delete permanently
          </button>
        </div>
      </Modal>
    </>
  );
}
