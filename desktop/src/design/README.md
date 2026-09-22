# Desktop design tokens

The desktop client uses a dense, flat visual language. `tokens.h` is the C++
contract and `resources/app.qss` is the widget implementation. New widgets must
consume those values instead of introducing nearby colors or dimensions.

## Do

- Use 1 px `#2A333A` borders to separate surfaces.
- Keep control corners square or at the shared 2 px radius.
- Use amber for selection, green for healthy state, and blue for actions.
- Keep data rows compact and use the mono face for IDs and diagnostics.

```text
+------------------------+
| DISPLAY                |
|------------------------|
| exact 1 px separators  |
+------------------------+
```

## Don't

- Do not use gradients, shadows, glow, glass effects, or decorative blur.
- Do not use a radius above 2 px.
- Do not increase spacing without improving scanability or input accuracy.

The `qss_policy` tests exercise both the production stylesheet and a known-bad
fixture, so a policy regression fails locally and in CI.
