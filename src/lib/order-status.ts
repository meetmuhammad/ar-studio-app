/**
 * Who may mark an order as Delivered: admins only.
 *
 * Staff may create and edit orders with any other status. An order that is
 * ALREADY Delivered may still be edited by staff (it may stay Delivered, or
 * move to another status); what staff cannot do is make an order Delivered.
 *
 * Enforced in three places, all with this rule:
 *   - the order form (Delivered option disabled for staff),
 *   - POST /api/orders and PATCH /api/orders/[id] (403),
 *   - the database trigger orders_staff_cannot_mark_delivered
 *     (supabase/migrations/20261226000000_staff_cannot_mark_delivered.sql),
 *     which covers create_order / update_order and direct PostgREST writes.
 */

export const DELIVERED = 'Delivered'

export const DELIVERED_ADMIN_ONLY = 'Only an admin can mark an order as Delivered'

/**
 * True when `role` may not set `nextStatus`. `currentStatus` is the saved
 * status (undefined/null when creating).
 */
export function deliveredForbidden(
  role: string | null | undefined,
  nextStatus: string | null | undefined,
  currentStatus?: string | null
): boolean {
  if (role === 'admin') return false
  return nextStatus === DELIVERED && currentStatus !== DELIVERED
}
