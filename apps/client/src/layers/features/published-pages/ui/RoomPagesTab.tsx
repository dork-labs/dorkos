import { useRouteRoom } from '@/layers/entities/room';
import { Skeleton } from '@/layers/shared/ui';
import { PublishedPagesList } from './PublishedPagesList';

/**
 * A room's Pages tab in the right panel (DOR-5779): the pages published from
 * this room, newest change first, with "See all" opening the Pages screen
 * filtered to the room. Only the person who owns the pages sees any; the
 * server answers everyone else with none.
 */
export function RoomPagesTab() {
  const route = useRouteRoom();
  return (
    <div className="space-y-2 p-3">
      <h2 className="text-muted-foreground px-3 pt-1 text-xs font-medium">Published here</h2>
      {route.status === 'ready' ? (
        <PublishedPagesList
          key={route.roomId}
          scope={{ kind: 'room', roomId: route.roomId }}
          density="compact"
        />
      ) : route.status === 'loading' ? (
        <Skeleton className="h-12 w-full" />
      ) : null}
    </div>
  );
}
