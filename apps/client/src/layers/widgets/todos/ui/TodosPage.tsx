import { openNewTodo, TodoList } from '@/layers/features/todos';
import { PageContainer, PageHeading } from '@/layers/shared/ui';

/**
 * To-dos page, at `/todos`: the person's list, opening on what is assigned to them. New to-do
 * lives in the page's bar (`NewTodoButton`).
 */
export function TodosPage() {
  return (
    <>
      <PageHeading>To-dos</PageHeading>
      <PageContainer width="wide">
        <TodoList onNewTodo={openNewTodo} />
      </PageContainer>
    </>
  );
}
