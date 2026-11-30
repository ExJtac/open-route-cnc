# OpenRoute CNC

OpenRoute is an Apache-2.0 workbench for drawing and routing parts on a three-axis CNC. The same interface runs from the standalone HTML file or a local development server. The application stores drafts in your browser and uses local files for import, project backups, and G-code export.

**Beta.** The browser workflow and CAM geometry are tested in software. Controller and machine behavior require independent verification before cutting.

## Try the sample

Open the HTML file from the [GitHub release](https://github.com/ExJtac/open-route-cnc/releases). The Contour tray example includes a recessed pocket, V-bit engraving, a variable-depth maker’s mark, and a profile held by four tabs. Choose **New → Sample relief** to try a 3D job with roughing and finishing.

1. **Design.** Set stock, clearance, work origin, and machine envelope. Draw a rectangle, circle, line, or polygon. Drag vectors to move them, or use the Vectors panel for numeric position and dimensions. Shift-click to select multiple vectors.
2. **Toolpaths.** Assign selected vectors, set cutting depth and tool, and put the operations in machining order. Use the tool library to set feed, plunge, stepdown, stepover, and spindle speed.
3. **Preview.** Scrub programmed motion or inspect the approximate isometric stock. Feed time excludes travel, acceleration, dwell, and tool changes.
4. **Export.** Choose your controller and millimeters or inches. Review the G-code and download the numbered files. Use the listed order, the correct tool, and a verified G54 with Z zero on the stock top. Follow the post-specific offset and tool-length instructions shown during export. Confirm machine fit, cutter reach, workholding, spindle setup, and clearance in your controller before any live cut.

When consecutive toolpaths use the same tool, choose **Review G-code → Program layout → Combine adjacent toolpaths with the same tool**. Each combined file covers the range of toolpath numbers shown in its name. Toolpaths run in the order shown in the planner, with a clearance move between them. Each tool change begins a new file.

Save **.oroute** to keep a portable project that includes the drawing, stock, workholding, settings, tools, and operation order. Open it to replace the current draft, or import an SVG or DXF to add vectors to the draft. The workbench opens OpenRoute project versions 1 through 7.

## Supported work

| Area | Coverage |
| --- | --- |
| Design | Drag-to-draw primitives, polygon clicks, multi-selection, move, duplicate, delete, numeric bounds, undo and redo |
| SVG | Planar paths, lines, polylines, polygons, rectangles, circles, and ellipses with transforms. SVG export preserves scale and writes project centerlines and outlines. Convert text and symbols to paths before import. Styles that hide or clip geometry require flattening. |
| DXF | ASCII DXF model-space lines, circular arcs, circles, and planar polylines, including bulges. Unitless files use millimeters. Unsupported entity types stop import. |
| Profile | On-line, inside, and outside tool-center paths with optional ramps and four tabs. Offset profiles account for nested outlines and order inner outlines before outer ones. |
| Pocket | Flat-end-mill raster clearing with a boundary finish and island preservation. Cutter radius limits what can be cleared near narrow features and inside corners. |
| Engrave and drill | Fixed-depth line engraving and peck drilling at selected vector bounding-box centers. |
| V-carve | Automatic selection between medial paths for small convex outlines and bounded raster cuts for concave outlines or outlines with nested holes. |
| 3D relief | Binary and ASCII STL top-surface projection, flat-end roughing, layered ball-nose finishing, stock and vector boundaries, and wrapped rotary output. |
| Workholding | Rectangular keep-outs inside the stock, cutter-sweep checks for those regions, and clearance checks against their entered heights. |
| Posts | Grbl 1.1, grblHAL, FluidNC, LinuxCNC, Mach3 Mill, MASSO G3, EdingCNC, and Centroid CNC12 Mill. Export individual toolpaths or combine consecutive toolpaths that use one tool. |

Design dimensions are millimeters. Curves are tessellated for machining. Closed vectors retain their closure, and the cutter compensation engine works on a 0.001 mm integer grid. Stock preview samples the cutter path on a raster, so details smaller than a cell are approximate. Start depth below the stock top assumes the material above that plane has already been cleared. Machine control, undercuts, multi-sheet nesting, and full native Vectric project editing are outside this release.

Set **Ramp length** on a profile to descend along the tool centerline over that distance on each pass. The cut starts from the previous pass depth, observes the tool’s vertical feed limit, and finishes the full profile at the new depth. A ramp on a tabbed through-cut must fit before its first tab. Set the length to zero for a straight plunge.

## Machine a 3D relief

1. In **Design → 3D relief**, import an STL. Orient the model so the side to machine faces positive Z. The importer treats STL coordinates as millimeters, centers the model on the stock, and scales it down to fit when needed.
2. Set the left and bottom positions, width, relief depth, and distance from the stock top to the top of the relief. The **Target relief** view shows the highest surface at each XY location.
3. In **Toolpaths**, add **3D roughing** with a flat end mill. Set the raster direction, boundary margin, sampling distance, and stock to leave for finishing. Choose **Model bounds** to extend the raster beyond the relief footprint, **Stock bounds** to machine across the stock, or **Selected vectors** to keep the cutter inside closed regions. Nested vector holes stay uncut. The wall allowance further insets the cutter from those vector boundaries.
4. Add **3D finishing** with a ball nose. Each stepdown pass samples the upper surface and protects it across the entire cutter sweep. Set a **Flat-surface scallop target** to reduce row spacing based on the cutter radius and the desired ridge height between passes. A zero target uses the tool’s stepover. The planner shows the resulting spacing. Steep or curved areas can leave different ridge heights. Smaller sampling distances and stepovers increase computation and program moves.
5. In **Preview → 3D stock**, compare the machined stock to the target relief. Export roughing and finishing separately and run them in order.

The importer accepts one model of up to 12,000 triangles and 2 MB. It uses the upper envelope of overlapping faces and omits vertical faces from the projection. The base height fills gaps outside the projected surface within the machining boundary. The three-axis paths leave material at tight corners and steep walls where the cutter cannot reach. Finishing uses depth passes with conservative interpolation, so it can leave a small residual surface between grid rows or along steep features. Holder clearance and tool stickout require machine-specific checks.

## Carve lettering and irregular outlines

Import lettering converted to closed SVG paths and select the outer outlines and any inner counters together. The **Automatic** V-carve strategy uses medial paths for separate convex outlines up to 48 vertices when the complete relief fits the chosen bit and depth. It uses raster paths for other valid outlines, including concave shapes and nested holes.

Use **Raster (complex)** to apply a maximum depth to wide regions and preserve holes even when the outline cannot fit the full V profile. The depth is limited by the entered maximum and tool diameter. Sampling distance and tool stepover determine how closely the raster approaches corners and flat areas. The planner supports up to 6,000 outline vertices per V-carve, subject to raster and output size limits. Overlapping, touching, or self-crossing outlines need cleanup before carving.

## Open a native Vectric project

Choose a **.crv** file up to 16 MB from **Open**. OpenRoute reads it locally and shows the application version, embedded drawing preview, and stock dimensions for verified V12.0 material records. Choose **Import editable contours** to recover lines, circular arcs, and cubic Béziers from supported single-sheet designs. This includes curves nested in verified groups. Choose a vector in **Design → Vectors**, then **Select source group** to select all recovered members for a toolpath. **Start job with this stock** opens a blank job with those dimensions.

Compare the editable drawing with the embedded preview before assigning toolpaths. In **Design → Text**, edit the recovered wording, baseline, cap height, and angle. Choose a local TTF or OTF font and select **Generate outlines** to make closed contours, including letter counters. The project stores the text and contours. Font substitution and source typography can change the result. Use SVG or DXF for text on a curve, exact original lettering geometry, and multi-sheet drawings.

Select **Include disabled toolpath drafts** to import supported saved profiles, V-carves, and pockets. OpenRoute uses the saved vector selections and depth settings and generates fresh motion. Verified cutters used by the drafts are added to the job tool library, including their cutting geometry and spindle speed. A cutter with unverified feed units has blank feed fields. Set both before exporting. Review each cutter, pass, and tab placement before enabling export. A V-carve saved at full depth needs a maximum depth for OpenRoute. Linked live text needs generated outlines. A pocket draft uses one cutter and OpenRoute's own clearing passes. Operations with unsupported settings or incomplete selections remain in the inspector for reference.

OpenRoute recovered 27 contours and a pocket draft from Vectric's public [simple sign](https://www.vectric.com/vectric-community/free-projects/free-trial-projects/create-a-simple-sign/). It recovered 22 contours, editable text, and a V-carve draft from the [V-carved sign](https://www.vectric.com/vectric-community/free-projects/free-trial-projects/create-a-v-carved-sign/). Both designs also yielded a cutout profile draft. The metric [profile toolpath sample](https://www.vectric.com/vectric-community/free-projects/free-trial-projects/import-vectors-and-create-profile-toolpaths/) opens in inspection mode because it has multiple sheets.

The inspector also shows an embedded **3D preview** and the folder paths of saved operations when available. **Keep all recovered cutters** brings recognized flat end mills, ball noses, and V-bits into the job tool library. **Start job with this stock** can carry those cutters into an empty job for an STL import. Native relief geometry and 3D machining recipes still require a separate transfer. [Vectric 3D model sample](https://www.vectric.com/vectric-community/free-projects/free-trial-projects/import-and-machine-a-3d-model)

## Nest parts on a sheet

Select the closed outlines in **Design → Vectors**, then choose **Nest parts**. Set part spacing, stock border, copies, and the rotation increment. The layout uses polygon contact and clearance, so a smaller part can fit into the concave space beside another part. To allow placement inside a hole, select its closed outline along with the outer part and enable **Place parts inside selected holes**.

Contained vectors move with the part, and copies inherit the original vectors' toolpath assignments. Clamps, reliefs, and unselected work reserve space. The preview shows the proposed arrangement first. Apply it when all parts fit, then review the recalculated toolpaths. Nesting uses a single rectangular sheet and a bounded placement search.

## Machine a rotary cylinder

Open **New → Sample rotary** to inspect a complete job. To configure your own, use **Design → Job setup → Rotary setup**. Enter the blank diameter, allowed angular travel, and maximum A cutting rate. Set the usable X length between the fixtures and an appropriate radial cut limit.

Draw or import unwrapped vectors. The horizontal coordinate runs along X and the vertical coordinate is distance from the seam around the blank. Assign the vectors to **Engrave** and use **Preview → Rotary view** to review the wrapped centerlines. This view plots cutter motion on a cylinder.

Open **New → Sample rotary relief** for flat-end roughing and ball-nose finishing. For your own job, import an STL with the relief laid out flat. Its Y position maps to angle and its relief depth maps to radial Z below the crown. Choose a model, stock, or closed-vector machining boundary and keep the cutter between the fixtures and clear of the seam. Check the flat model in **Unwrapped target** and the posted motion in **Rotary view**.

Rotary relief machining conservatively accounts for the reduced diameter at deeper cuts. This can leave material near steep details. It works on the upper surface of an unwrapped relief and fits within a single A-axis sector. Full-cylinder mesh unwrapping and seam-spanning cuts remain outside this release.

Choose **LinuxCNC** or **Mach3 Mill** and configure a non-wrapping A axis about X in absolute degrees. Set G54 X0 at the configured axial start or center, Y0 on the cylinder centerline, Z0 at the crown, and A0 on the seam. Export replaces transverse motion with A. It uses G93 inverse-time feed while rotating and G94 for axial and plunge moves. Verify the direction, workholding, clearance, feed mode and travel on the controller before cutting. [LinuxCNC rotary feed](https://www.linuxcnc.org/docs/html/gcode/overview.html#_linear_and_rotary_axis), [Mach3 Mill manual](https://www.machsupport.com/ftp/Docs/Mach3Mill_1.84.pdf)

## Controller settings

| Controller | Output | Setup |
| --- | --- | --- |
| Grbl 1.1, grblHAL, FluidNC | `.nc` | Uses the shared linear-motion subset and second-based spindle dwell. [Grbl](https://github.com/gnea/grbl#grbl-v11-features), [grblHAL](https://github.com/grblHAL/core#supported-g-codes), [FluidNC](https://github.com/bdring/fluidnc-wiki-content/blob/main/features/grbl_compatibility.md) |
| LinuxCNC | `.ngc` | Selects exact path mode and uses second-based spindle dwell. [LinuxCNC G-code](https://www.linuxcnc.org/docs/html/gcode.html) |
| Mach3 Mill | `.tap` | Selects exact stop mode. Match the G04 dwell setting to the controller profile. [Mach3 Mill manual](https://www.machsupport.com/wp-content/uploads/2013/02/Mach3Mill_1.84.pdf) |
| MASSO G3 | `.nc` | Keeps controller-managed tool length compensation and uses millisecond spindle dwell. Verify the installed tool and its measured length offset before starting each file. [Supported G-codes](https://docs.masso.com.au/supported-g-codes/), [MASSO tool setter](https://docs.masso.com.au/wiring-and-setup/touch-plate) |
| EdingCNC | `.cnc` | Selects exact path mode. Match the G04 dwell units to the controller setting. [Supported G-codes](https://docs.edingcnc.com/supported-g-code), [Dwell](https://docs.edingcnc.com/g4-dwell) |
| Centroid CNC12 Mill | `.cnc` | Clears the XYZ local shift with G52, disables geometry smoothing for the job, and uses second-based dwell. CNC12 Free has a 50 kB mill program limit. [Mill operator manual](https://www.centroidcnc.com/centroid_diy/downloads/operator_manuals/centroid-cnc12-mill-operator-manual.pdf), [Edition limits](https://www.centroidcnc.com/centroid_diy/software_options.html) |

## Develop

Keep OpenRoute's latest intended source public on GitHub under the project license. Use one checkout and commit publishable source and tests together. Keep credentials, customer files, proprietary projects, and local build artifacts out of the repository. Keep Bidlark and its data in its private repository.

Use Node 22.12 or later. The package lock records the npm 10.9.7 dependency tree.

```sh
npm ci
npm run dev
```

```sh
npm test
npm run build
npx playwright install chromium
npm run test:browser
```

The build prints its temporary output path. Use `npm run preview` to serve that build or open its `index.html` directly. Browser tests exercise rendering, editing, persistence, import, 3D preview, export, mobile layout, and launching the standalone HTML with network access disabled.

[Apache-2.0 license](../LICENSE). The standalone application embeds the licenses and notices for its runtime dependencies. The [Clipper notice](CLIPPER-NOTICE.md) covers the bundled polygon offset code.
