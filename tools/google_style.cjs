// The four Google TypeScript Style Guide rules that oxlint does not have.
const LOWER = /^_?[a-z][A-Za-z0-9]*$/,
  UPPER = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/,
  PASCAL = /^[A-Z][A-Za-z0-9]*$/;
const rule = create => ({meta: {type: 'problem', schema: []}, create});
const check = (ctx, id, ok, want) => {
  if (id?.type === 'Identifier' && !ok.some(r => r.test(id.name)))
    ctx.report({node: id, message: `'${id.name}' must be ${want}.`});
};
const isExport = n => n.type === 'ExportNamedDeclaration' && n.declaration;
module.exports = {
  meta: {name: 'google'},
  rules: {
    'no-private-identifier': rule(ctx => ({
      PropertyDefinition(n) {
        if (n.key.type === 'PrivateIdentifier')
          ctx.report({node: n.key, message: 'Use `private`, not #private.'});
      },
      MethodDefinition(n) {
        if (n.key.type === 'PrivateIdentifier')
          ctx.report({node: n.key, message: 'Use `private`, not #private.'});
      },
    })),
    'no-array-constructor': rule(ctx => {
      const f = n => {
        if (n.callee.type === 'Identifier' && n.callee.name === 'Array')
          ctx.report({node: n, message: 'Use a literal or Array.from.'});
      };
      return {NewExpression: f, CallExpression: f};
    }),
    naming: rule(ctx => {
      const fn = n => {
        check(ctx, n.id, [LOWER], 'lowerCamelCase');
        n.params.forEach(p =>
          check(
            ctx,
            p.type === 'AssignmentPattern' ? p.left : p,
            [LOWER],
            'lowerCamelCase',
          ),
        );
      };
      const type = n => check(ctx, n.id, [PASCAL], 'UpperCamelCase');
      return {
        FunctionDeclaration: fn,
        FunctionExpression: fn,
        ArrowFunctionExpression: fn,
        ClassDeclaration: type,
        TSInterfaceDeclaration: type,
        TSTypeAliasDeclaration: type,
        TSEnumDeclaration: type,
        VariableDeclarator(n) {
          check(ctx, n.id, [LOWER, UPPER], 'lowerCamelCase or CONSTANT_CASE');
        },
      };
    }),
    'export-jsdoc': rule(ctx => ({
      Program(p) {
        const docs = ctx.sourceCode
          .getAllComments()
          .filter(c => c.type === 'Block' && c.value.startsWith('*'));
        for (const n of p.body.filter(isExport)) {
          const end = n.range[0];
          if (
            !docs.some(
              c =>
                c.range[1] <= end &&
                /^\s*$/.test(ctx.sourceCode.text.slice(c.range[1], end)),
            )
          )
            ctx.report({
              node: n,
              message: 'An exported symbol must have a JSDoc comment.',
            });
        }
      },
    })),
  },
};
