/** Customers: the shape the API sends and the limits shared by the screen and the server. */

export const CUSTOMER_LIMITS = { name: 120, email: 254, phone: 40, note: 2000 } as const;

export interface CustomerView {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}
