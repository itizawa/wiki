import { describe, expect, it } from "vitest";
import { applyOps, normalizePositions, StructureOpError, StructureValidationError } from "./apply";
import { commitStructureInput, structureOpSchema, type StructureOpInput } from "./ops";
import { childrenByParent, type StructureState, type TreeNode } from "./types";
import { validateTree } from "./validate";

const T = "t_main";

const page = (id: string, parentNodeId: string | null, position: string): TreeNode => ({
  nodeId: id,
  pageId: id,
  parentNodeId,
  position,
});

function base(): StructureState {
  return {
    trees: {
      [T]: {
        treeId: T,
        nodes: [page("a", null, "a0"), page("b", null, "a1"), page("a1", "a", "a0"), page("b1", "b", "a0")],
      },
    },
  };
}

const ops = (...input: StructureOpInput[]) => input.map((o) => structureOpSchema.parse(o));
const node = (s: StructureState, treeId: string, nodeId: string) =>
  s.trees[treeId]!.nodes.find((n) => n.nodeId === nodeId);
const kidsOf = (s: StructureState, parent: string | null) =>
  (childrenByParent(s.trees[T]!.nodes).get(parent) ?? []).map((n) => n.nodeId);

describe("applyOps", () => {
  it("moves a page under another page and appends it after existing children", () => {
    const { state, changedTreeIds } = applyOps(base(), ops({ type: "move", treeId: T, nodeId: "a1", newParentNodeId: "b" }));
    expect(kidsOf(state, "b")).toEqual(["b1", "a1"]);
    expect(kidsOf(state, "a")).toEqual([]);
    expect(changedTreeIds).toEqual([T]);
  });

  it("moves a page together with its children", () => {
    const { state } = applyOps(base(), ops({ type: "move", treeId: T, nodeId: "a", newParentNodeId: "b1" }));
    expect(node(state, T, "a")!.parentNodeId).toBe("b1");
    expect(node(state, T, "a1")!.parentNodeId).toBe("a");
  });

  it("does not mutate the input state", () => {
    const input = base();
    applyOps(input, ops({ type: "move", treeId: T, nodeId: "a1", newParentNodeId: "b" }));
    expect(node(input, T, "a1")!.parentNodeId).toBe("a");
  });

  it("rejects moving a page under itself or its own descendant", () => {
    expect(() => applyOps(base(), ops({ type: "move", treeId: T, nodeId: "a", newParentNodeId: "a1" }))).toThrow(StructureOpError);
    expect(() => applyOps(base(), ops({ type: "move", treeId: T, nodeId: "a", newParentNodeId: "a" }))).toThrow(StructureOpError);
  });

  it("adds a page under another page", () => {
    const { state } = applyOps(base(), ops({ type: "add_to_tree", treeId: T, pageId: "c", parentNodeId: "a" }));
    expect(node(state, T, "c")).toEqual(expect.objectContaining({ nodeId: "c", pageId: "c", parentNodeId: "a" }));
    expect(kidsOf(state, "a")).toEqual(["a1", "c"]);
  });

  it("rejects adding the same page twice to a tree", () => {
    expect(() => applyOps(base(), ops({ type: "add_to_tree", treeId: T, pageId: "a1", parentNodeId: null }))).toThrow(/already in tree/);
  });

  it("no longer accepts operations that create or delete trees", () => {
    expect(structureOpSchema.safeParse({ type: "create_tree", treeKey: "by-theme", name: "テーマ別" }).success).toBe(false);
    expect(structureOpSchema.safeParse({ type: "delete_tree", treeId: T }).success).toBe(false);
  });

  it("no longer accepts folder operations", () => {
    for (const op of [
      { type: "create_folder", treeId: T, title: "F", parentNodeId: null },
      { type: "rename_folder", treeId: T, nodeId: "a", title: "F" },
      { type: "split_folder", treeId: T, nodeId: "a", groups: [{ title: "G", nodeIds: ["a1"] }] },
    ]) {
      expect(structureOpSchema.safeParse(op).success).toBe(false);
    }
  });

  it("refuses to remove a page that still has children", () => {
    expect(() => applyOps(base(), ops({ type: "remove_node", treeId: T, nodeId: "a" }))).toThrow(/children/);
  });

  it("removes a leaf page", () => {
    const { state } = applyOps(base(), ops({ type: "remove_node", treeId: T, nodeId: "a1" }));
    expect(node(state, T, "a1")).toBeUndefined();
  });

  it("checks page existence through the context", () => {
    expect(() =>
      applyOps(base(), ops({ type: "add_to_tree", treeId: T, pageId: "zz", parentNodeId: null }), { pageExists: () => false }),
    ).toThrow(/does not exist/);
  });

  it("tells which operation failed, and why", () => {
    const failure = (...input: StructureOpInput[]) => {
      try {
        applyOps(base(), ops(...input), { pageExists: (id) => id !== "zz" });
      } catch (err) {
        if (err instanceof StructureOpError) return [err.code, err.opIndex];
        throw err;
      }
      return null;
    };
    const fine: StructureOpInput = { type: "merge_candidate", pageIds: ["a", "b"], intoPageId: "a" };
    expect(failure(fine, { type: "move", treeId: "nope", nodeId: "a", newParentNodeId: null })).toEqual(["tree_not_found", 1]);
    expect(failure({ type: "move", treeId: T, nodeId: "nope", newParentNodeId: null })).toEqual(["node_not_found", 0]);
    expect(failure({ type: "move", treeId: T, nodeId: "a", newParentNodeId: "nope" })).toEqual(["node_not_found", 0]);
    expect(failure({ type: "move", treeId: T, nodeId: "a", newParentNodeId: "a1" })).toEqual(["cycle", 0]);
    expect(failure({ type: "add_to_tree", treeId: T, pageId: "zz", parentNodeId: null })).toEqual(["page_not_found", 0]);
    expect(failure({ type: "add_to_tree", treeId: T, pageId: "a", parentNodeId: null })).toEqual(["duplicate_page", 0]);
    expect(failure({ type: "add_to_tree", treeId: T, pageId: "c", parentNodeId: "nope" })).toEqual(["node_not_found", 0]);
    expect(failure({ type: "remove_node", treeId: T, nodeId: "nope" })).toEqual(["node_not_found", 0]);
    expect(failure({ type: "remove_node", treeId: T, nodeId: "a" })).toEqual(["has_children", 0]);
  });

  it("reports only the trees that changed", () => {
    const changed = (...input: StructureOpInput[]) => applyOps(base(), ops(...input)).changedTreeIds;
    expect(changed({ type: "add_to_tree", treeId: T, pageId: "c", parentNodeId: null })).toEqual([T]);
    expect(changed({ type: "remove_node", treeId: T, nodeId: "a1" })).toEqual([T]);
    // 統合の候補は知らせるだけで、構造は変えない
    expect(changed({ type: "merge_candidate", pageIds: ["a", "b"], intoPageId: "a" })).toEqual([]);
  });

  it("puts a page at the given position, and at the end when it is moved within the same parent without one", () => {
    const { state: added } = applyOps(base(), ops({ type: "add_to_tree", treeId: T, pageId: "c", parentNodeId: null, position: "a0V" }));
    expect(kidsOf(added, null)).toEqual(["a", "c", "b"]);
    const { state: moved } = applyOps(base(), ops({ type: "move", treeId: T, nodeId: "a", newParentNodeId: null }));
    expect(kidsOf(moved, null)).toEqual(["b", "a"]);
  });

  it("keeps the last page where it is when it is moved to the end again", () => {
    // 自分自身を兄弟に数えると、動かすたびに位置の文字列が伸びていく
    const { state } = applyOps(base(), ops({ type: "move", treeId: T, nodeId: "b", newParentNodeId: null }));
    expect(node(state, T, "b")!.position).toBe("a1");
  });

  it("renumbers siblings that end up with the same position", () => {
    const { state } = applyOps(base(), ops({ type: "move", treeId: T, nodeId: "a1", newParentNodeId: "b", position: "a0" }));
    const positions = childrenByParent(state.trees[T]!.nodes).get("b")!.map((n) => n.position);
    expect(new Set(positions).size).toBe(2);
  });

  it("renumbers only the siblings that share a position, and keeps their order", () => {
    const nodes = [page("a", null, "a5"), page("b", null, "a7"), page("x", "a", "a3"), page("y", "a", "a3"), page("z", "a", "a4")];
    normalizePositions(nodes);
    expect(nodes.filter((n) => n.parentNodeId === null).map((n) => n.position)).toEqual(["a5", "a7"]);
    expect(childrenByParent(nodes).get("a")!.map((n) => n.nodeId)).toEqual(["x", "y", "z"]);
    expect(new Set(nodes.filter((n) => n.parentNodeId === "a").map((n) => n.position)).size).toBe(3);
  });
});

describe("commitStructureInput", () => {
  const op = { type: "remove_node", treeId: T, nodeId: "a1" };
  it("takes 1 to 1000 operations", () => {
    expect(commitStructureInput.safeParse({ ops: [op] }).success).toBe(true);
    expect(commitStructureInput.safeParse({ ops: Array(1000).fill(op) }).success).toBe(true);
    expect(commitStructureInput.safeParse({ ops: [] }).success).toBe(false);
    expect(commitStructureInput.safeParse({ ops: Array(1001).fill(op) }).success).toBe(false);
  });
  it("refuses a broken position, and a merge of fewer than two pages", () => {
    const ok = (op: object) => commitStructureInput.safeParse({ ops: [op] }).success;
    expect(ok({ type: "move", treeId: T, nodeId: "a", newParentNodeId: null, position: "a0!" })).toBe(false);
    expect(ok({ type: "merge_candidate", pageIds: ["a"], intoPageId: "a" })).toBe(false);
  });
});

describe("validateTree", () => {
  it("detects orphans and cycles", () => {
    const issues = validateTree({
      treeId: T,
      nodes: [page("a", "b", "a0"), page("b", "a", "a0"), page("c", "missing", "a0")],
    });
    const codes = new Set(issues.map((i) => i.code));
    expect(codes).toContain("cycle");
    expect(codes).toContain("orphan");
  });

  it("accepts a sound tree, however deep and in any order", () => {
    expect(validateTree({ treeId: T, nodes: [page("c", "b", "a0"), page("b", "a", "a0"), page("a", null, "a0"), page("d", "a", "a1")] })).toEqual([]);
  });

  it("detects the same page placed twice, and names the node of each issue", () => {
    const issues = validateTree({ treeId: T, nodes: [page("a", null, "a0"), page("a", null, "a1"), page("b", "gone", "a0")] });
    expect(issues.map((i) => [i.code, i.nodeId])).toEqual([["duplicate_node", "a"], ["duplicate_page", "a"], ["orphan", "b"]]);
  });

  it("requires every node to be a page with nodeId = pageId", () => {
    const issues = validateTree({ treeId: T, nodes: [{ nodeId: "x", pageId: "y", parentNodeId: null, position: "a0" }] });
    expect(issues.map((i) => i.code)).toContain("invalid_page_node");
  });

  it("is surfaced as StructureValidationError from applyOps", () => {
    const broken = base();
    broken.trees[T]!.nodes.push(page("x", "nope", "a0"));
    expect(() => applyOps(broken, ops({ type: "move", treeId: T, nodeId: "a1", newParentNodeId: "b" }))).toThrow(StructureValidationError);
    expect(() => applyOps(broken, ops({ type: "move", treeId: T, nodeId: "a1", newParentNodeId: "b" }))).toThrow("structure validation failed: orphan");
  });
});
