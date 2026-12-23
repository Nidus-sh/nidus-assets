import { api } from "@itam/convex/api";
import { useConvex } from "convex/react";
import { useEffect, useState } from "react";
import { AssetRow } from "~/components/rows";
import { ActionRow, FormScreen, Message, NavRow, Section } from "~/components/ui";
import { useLive } from "~/lib/data";
import { formatMoney } from "~/lib/format";
import { RECENT_ICONS, recentHref, useRecents } from "~/lib/recents";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { ScreenOptions, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

type Results = {
  assets: { id: string; name: string; assetTag: string; status: string; categoryName: string; assigneeName: string | null; locationName: string | null }[];
  stock: { id: string; name: string; sku: string }[];
  people: { key: string; userId: string | null; personId: string | null; displayName: string; email: string | null }[];
  invoices: { id: string; vendor: string | null; fileName: string; invoiceNumber: string | null; amountMinor: number | null; currency: string | null }[];
};

/** One search over assets, stock, people, locations and invoices; recents and suggestions while idle. */
export default function SearchScreen() {
  const { can, has } = useSession();
  const router = useListRouter();
  const convex = useConvex();
  const recents = useRecents();
  const [text, setText] = useState("");
  const [results, setResults] = useState<Results | null>(null);
  const [searching, setSearching] = useState(false);
  const canCatalog = can("assets.read") || can("inventory.read");
  const ask = useLive(api.askData.status, canCatalog || can("projects.read") ? {} : "skip");
  const locations = useLive(api.locations.list, canCatalog ? {} : "skip");
  const term = text.trim();

  useEffect(() => {
    if (!term) {
      setResults(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      setSearching(true);
      void Promise.all([
        can("assets.read")
          ? convex.query(api.assets.listPage, { query: term, paginationOpts: { numItems: 20, cursor: null } }).then((r) => r.page).catch(() => [])
          : [],
        can("inventory.read") ? convex.query(api.stock.search, { query: term }).then((r) => r.items.slice(0, 10)).catch(() => []) : [],
        can("people.read") ? convex.query(api.people.searchRecipients, { search: term, limit: 10 }).then((r) => r.recipients).catch(() => []) : [],
        canCatalog && has("invoices") ? convex.query(api.invoices.search, { query: term }).then((r) => r.invoices.slice(0, 10)).catch(() => []) : [],
      ]).then(([assets, stock, people, invoices]) => {
        if (cancelled) return;
        setResults({ assets, stock, people, invoices } as unknown as Results);
        setSearching(false);
      });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term]);

  const lower = term.toLowerCase();
  const places = term
    ? (locations.data?.locations ?? []).filter((row) => row.name.toLowerCase().includes(lower) || (row.code ?? "").toLowerCase().includes(lower)).slice(0, 10)
    : [];
  const open = (href: Parameters<typeof router.push>[0]) => {
    recents.rememberSearch(term);
    router.push(href);
  };
  const empty = results && !results.assets.length && !results.stock.length && !results.people.length && !results.invoices.length && !places.length;

  return (
    <>
      <ScreenOptions
        options={{
          title: "Search",
          headerSearchBarOptions: {
            placeholder: "Assets, stock, people, places, invoices",
            onChangeText: (event) => setText(event.nativeEvent.text),
            onSearchButtonPress: () => recents.rememberSearch(term),
            hideWhenScrolling: false,
            autoFocus: true,
          },
        }}
      />
      {term && empty && !searching ? (
        <Message icon="search" title="No results" message={`Nothing matches “${term}”.`} />
      ) : term ? (
        <FormScreen>
          {results?.assets.length ? (
            <Section title="Assets">
              {results.assets.map((asset) => (
                <AssetRow key={asset.id} asset={asset} onPress={() => open(routes.asset(asset.id))} />
              ))}
            </Section>
          ) : null}
          {results?.stock.length ? (
            <Section title="Inventory">
              {results.stock.map((item) => (
                <NavRow key={item.id} icon="inventory" title={item.name} value={item.sku} onPress={() => open(routes.stock(item.id))} />
              ))}
            </Section>
          ) : null}
          {results?.people.length ? (
            <Section title="People">
              {results.people.map((person) => (
                <NavRow
                  key={person.key}
                  icon="person"
                  title={person.displayName}
                  subtitle={person.email ?? undefined}
                  value={person.userId ? undefined : "Directory"}
                  onPress={() =>
                    open(
                      person.userId
                        ? { pathname: "/person/[id]", params: { id: person.userId, personId: person.personId ?? "" } }
                        : routes.directoryPerson(person.personId ?? ""),
                    )
                  }
                />
              ))}
            </Section>
          ) : null}
          {places.length ? (
            <Section title="Locations">
              {places.map((place) => (
                <NavRow key={place.id} icon="location" title={place.name} subtitle={place.path} value={place.code ?? undefined} onPress={() => open(routes.location(place.id))} />
              ))}
            </Section>
          ) : null}
          {results?.invoices.length ? (
            <Section title="Invoices">
              {results.invoices.map((invoice) => (
                <NavRow
                  key={invoice.id}
                  icon="document"
                  title={invoice.vendor ?? invoice.fileName}
                  subtitle={invoice.invoiceNumber ?? undefined}
                  value={invoice.amountMinor != null ? formatMoney(invoice.amountMinor, invoice.currency ?? "USD") : undefined}
                  onPress={() => open(routes.invoice(invoice.id))}
                />
              ))}
            </Section>
          ) : null}
          {searching ? (
            <Section>
              <NavRow title="Searching…" />
            </Section>
          ) : null}
        </FormScreen>
      ) : (
        <FormScreen>
          <Section>
            {ask.data?.enabled ? <NavRow title="GUS" subtitle="Chat about assets, projects, and stock" onPress={() => router.push(routes.ask)} /> : null}
            <NavRow icon="scan" title="Scan a label" onPress={() => router.push(routes.scan)} />
          </Section>
          {recents.searches.length ? (
            <Section title="Recent searches">
              {recents.searches.map((search) => (
                <NavRow key={search} icon="history" title={search} onPress={() => setText(search)} />
              ))}
            </Section>
          ) : null}
          {recents.viewed.length ? (
            <Section title="Recently viewed">
              {recents.viewed.map((item) => (
                <NavRow
                  key={`${item.kind}:${item.id}`}
                  icon={RECENT_ICONS[item.kind]}
                  title={item.title}
                  subtitle={item.subtitle ?? undefined}
                  onPress={() => router.push(recentHref(item))}
                />
              ))}
              <ActionRow label="Clear recents" destructive onPress={recents.clear} />
            </Section>
          ) : null}
          <Section title="Suggestions">
            {can("assets.read") ? (
              <>
                <NavRow icon="repair" title="Assets in repair" onPress={() => router.navigate({ pathname: "/assets", params: { status: "in_repair" } })} />
                <NavRow icon="help" title="Lost assets" onPress={() => router.navigate({ pathname: "/assets", params: { status: "lost" } })} />
                <NavRow icon="clock" title="Pending assets" onPress={() => router.navigate({ pathname: "/assets", params: { status: "pending" } })} />
                <NavRow icon="person" title="Assigned assets" onPress={() => router.navigate({ pathname: "/assets", params: { status: "assigned" } })} />
              </>
            ) : null}
            {can("inventory.read") ? <NavRow icon="warning" title="Low stock" onPress={() => router.navigate({ pathname: "/inventory", params: { low: "1" } })} /> : null}
            {can("discovery.read") ? <NavRow icon="discovery" title="Devices waiting for approval" onPress={() => router.push(routes.discovery())} /> : null}
            {can("notifications.read") ? <NavRow icon="inbox" title="Your inbox" onPress={() => router.push(routes.inbox)} /> : null}
            {canCatalog ? <NavRow icon="location" title="All locations" onPress={() => router.push(routes.locations)} /> : null}
          </Section>
        </FormScreen>
      )}
    </>
  );
}
