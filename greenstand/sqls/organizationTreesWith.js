/*
 * The WITH clause of the cluster queries of an organization map, when the
 * tree ids of the organization come as one bound array ($1). The source of
 * the ids: ../organizationTrees.js.
 */
const WITH_ORGANIZATION_TREES = `
        WITH org_tree_id AS (SELECT unnest($1::int[]) AS id)
`;

module.exports = { WITH_ORGANIZATION_TREES };
