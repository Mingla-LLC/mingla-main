/**
 * #4764 — Home's empty-Book tile (phone only). Lazy: home.tsx mounts it only
 * when the phone has the contacts module, so web never loads it.
 */
import React from "react";

import { useAuth } from "../../context/AuthContext";
import { LazyPhoneContactsFlow } from "../../features/phone-contacts/LazyPhoneContactsFlow";
import { useBrandPeople } from "../../hooks/marketing/useBrandPeople";
import { useCurrentBrandRole } from "../../hooks/useCurrentBrandRole";
import { EmptyBookContactsTile } from "./EmptyBookContactsTile";

export function HomeContactsTile(props: { brandId: string; brandName: string }): React.ReactElement | null {
  const { user } = useAuth();
  const role = useCurrentBrandRole(props.brandId);
  const roleResolved = !role.isLoading && !role.isError;
  const book = useBrandPeople(props.brandId, null, roleResolved, role.accepted, role.rank);
  const [open, setOpen] = React.useState(false);
  const bookCount = book.kind === "success" || book.kind === "refreshing" ? book.bookTotal : null;
  return (
    <>
      <EmptyBookContactsTile surface="home" userId={user?.id ?? null} bookCount={bookCount}
        onAddFromContacts={() => setOpen(true)} />
      <LazyPhoneContactsFlow visible={open} brandId={props.brandId} brandName={props.brandName} mode="book"
        event={null} onClose={() => setOpen(false)}
        onAdded={() => { setOpen(false); void book.refetch(); }} />
    </>
  );
}

export default HomeContactsTile;
