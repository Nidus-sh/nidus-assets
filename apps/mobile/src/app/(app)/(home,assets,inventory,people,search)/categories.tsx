import { api } from "@itam/convex/api";
import { CATEGORY_KIND_LABELS, type CategoryKind } from "@itam/shared";
import { Switch } from "@expo/ui";
import { Stack } from "expo-router";
import { useState } from "react";
import { HeaderButton } from "~/components/header";
import { toolbarIcons } from "~/components/toolbar";
import { FormScreen, Loading, Message, NavRow, Section } from "~/components/ui";
import { useLive } from "~/lib/data";
import { routes } from "~/lib/routes";
import { useSession } from "~/lib/session";
import { ScreenOptions, useIsSelected, useListColumn, useListRouter } from "~/lib/wide";

export { RouteError as ErrorBoundary } from "~/components/ui";

export default function CategoriesScreen() {
  const { can, access } = useSession();
  const router = useListRouter();
  const isSelected = useIsSelected();
  const inColumn = Boolean(useListColumn());
  const [showArchived, setShowArchived] = useState(false);
  const categories = useLive(api.categories.list, { includeArchived: true });
  const shown = (categories.data?.categories ?? []).filter((c) => showArchived || !c.isArchived);
  const canCreate = (can("assets.write") || can("inventory.write")) && !(access && "locationScope" in access && access.locationScope);
  return (
    <>
      <ScreenOptions
        options={{ title: "Categories" }}
        columnRight={canCreate ? () => <HeaderButton icon="add" label="New category" onPress={() => router.push("/category-form")} /> : undefined}
      />
      {!inColumn && canCreate ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button icon={toolbarIcons.add()} accessibilityLabel="New category" onPress={() => router.push("/category-form")} />
        </Stack.Toolbar>
      ) : null}
      {categories.status === "loading" ? (
        <Loading />
      ) : categories.status === "error" ? (
        <Message icon="warning" title="Couldn't load" message={categories.error} />
      ) : (
        <FormScreen>
          <Section>
            <NavRow
              icon="category"
              title="Category templates"
              subtitle="Built-in & company category blueprints"
              onPress={() => router.push(routes.categoryTemplates)}
            />
            <Switch label="Show archived" value={showArchived} onValueChange={setShowArchived} />
          </Section>
          <Section>
            {shown.map((category) => (
              <NavRow
                key={category.id}
                title={category.name}
                subtitle={category.isArchived ? "Archived" : undefined}
                value={CATEGORY_KIND_LABELS[category.kind as CategoryKind] ?? category.kind}
                onPress={() => router.push(routes.category(category.id))} selected={isSelected(routes.category(category.id))}
              />
            ))}
            {shown.length === 0 ? <NavRow title="No categories" /> : null}
          </Section>
        </FormScreen>
      )}
    </>
  );
}
