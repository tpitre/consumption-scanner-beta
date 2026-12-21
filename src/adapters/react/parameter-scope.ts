import ts from 'typescript';

function binds(name: ts.BindingName, text: string): boolean {
  return ts.isIdentifier(name)
    ? name.text === text
    : name.elements.some((part) => ts.isBindingElement(part) && binds(part.name, text));
}

// A default creates its closures before the function body has a scope.
// TypeScript 5.9 skips body variables there, but can still give us a
// function declaration from the body. Correct that one case for both
// JSX resolution and reads that can change a component or style object.
export function valueChecker(program: ts.Program): ts.TypeChecker {
  const checker = program.getTypeChecker();
  function value(location: ts.Node | undefined, symbol: ts.Symbol | undefined) {
    if (!location || !ts.isIdentifier(location)) return symbol;
    const name = location.text;
    let use: ts.Node = location;
    while (symbol?.valueDeclaration && ts.isFunctionDeclaration(symbol.valueDeclaration)) {
      const block = symbol.valueDeclaration.parent;
      if (!ts.isBlock(block)) break;
      const fn = block.parent;
      if (!ts.isFunctionLike(fn) || !('body' in fn) || fn.body !== block) break;
      let child = use;
      while (child.parent && child.parent !== fn) child = child.parent;
      if (!ts.isParameter(child) || child.parent !== fn) break;

      // All parameters bind here, even those initialized later. A named
      // function expression also introduces its own name inside the call.
      if (
        fn.parameters.some((p) => binds(p.name, name)) ||
        (ts.isFunctionExpression(fn) && fn.name?.text === name)
      )
        break;
      use = fn.parent;
      symbol = checker.resolveName(name, use, ts.SymbolFlags.Value | ts.SymbolFlags.Alias, false);
    }
    return symbol;
  }

  return {
    ...checker,
    getSymbolAtLocation(node) {
      return value(node, checker.getSymbolAtLocation(node));
    },
    getShorthandAssignmentValueSymbol(node) {
      const symbol = checker.getShorthandAssignmentValueSymbol(node);
      return node && ts.isShorthandPropertyAssignment(node) ? value(node.name, symbol) : symbol;
    },
  };
}
