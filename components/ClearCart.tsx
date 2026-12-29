"use client";
import { useEffect } from "react";
import { clearCart } from "@/lib/cart-store";

/** Empties the design studio's cart once the customer lands on their paid order. */
export function ClearCart() {
  useEffect(() => { clearCart(); }, []);
  return null;
}
