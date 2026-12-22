# Bozzetto

<img width="1180" height="820" alt="Bozzetto Screenshot" src="docs/screenshots/bozzetto.jpg" />

A *bozzetto* is the small clay study a sculptor makes before the real piece, where the rough form gets worked out.

Bozzetto is a studio in the browser to pose, sculpt and exhibit your work. Set up a mannequin for reference or as the armature for a figure, sculpt in clay with an Apple Pencil, drawing tablet or a mouse, then light it, render it and publish it. The four workspaces follow that order: **Armature**, **Sculpt**, **Paint**, **Stage**.

It installs to an iPad's home screen and works offline. Built as a study and teaching tool, and as a way to render out content. Shared under MIT for anyone who finds it useful.

**Live at [bozzetto.vidarrapp.se](https://bozzetto.vidarrapp.se)**

## Install as an app

Bozzetto installs to the home screen and opens fullscreen. That is the way to use it on an iPad. The gallery's **Install** button walks you through it.

- **iPad and iPhone (Safari):** Share button, **Add to Home Screen**, **Add**.
- **Android (Chrome):** the **⋮** menu, **Add to Home screen**, confirm.

Installed, it works offline: the app, the base meshes, the mannequins and the default lighting are all on the device. Updates download in the background and a notice says when one is ready.

Your work autosaves on your device. Nothing uploads unless you sign in and save or publish. There are no analytics and no ads. Deleting the app deletes the work kept on the device, so save a file or sign in for anything you want to keep.

## Armature

<img width="1180" height="820" alt="Bozzetto Screenshot - Armature mode" src="docs/screenshots/armature.jpg" />

A posable mannequin, for reference or as the start of a sculpt, and the first of four workspaces of one page: Armature, Sculpt, Paint and Stage, one `Shift`+`1` to `4` away from each other. Pick **Create → New Armature** in the gallery, or go to Armature from any workspace. No sign-in needed. Armature loads after the first frame when the scene has an armature, and the first time you go there otherwise, so Sculpt starts as fast as before.

- **Figures.** Four mannequins, male and female in realistic and stylized proportions, plus two block figures. You can also load your own rigged `.glb`.
- **Pose.** Tap a part to turn its joint, held within the joint's limits. Symmetry (`X`) mirrors the pose to the other side.
- **Reach.** Drag the ring at a hand or a foot and the limb follows. Pin a ring (a double-click, or hold it) to hold it in place while the rest of the figure moves. An arrowhead out from each knee and elbow aims the bend, and the one in front of the face is a point the head keeps looking at.
- **Feet on the floor.** Feet stand flat on the floor and stay planted through a crouch or a lean.
- **Proportions.** Change the size and length of each part.
- **Remesh to a figure.** Turns the posed mannequin into one clay object in the same scene, in the Armature tab or in Sculpt's Model tab, in one undo step. Pressed again it adds another. A figure is made only by pressing the button, never by changing workspace.
- **The mannequin elsewhere.** Until you make a figure, the posed mannequin shows in Sculpt, Paint and Stage too and is listed in the Scene tab; a stroke on it asks whether to remesh it. After that it shows only in Armature.
- **Files.** The armature autosaves and shows as a card in the gallery. **File → Save** writes an `.armature` file.

## Sculpt

<img width="1180" height="820" alt="Bozzetto Screenshot - Sculpt mode" src="docs/screenshots/sculpt.jpg" />

Pick **Create → New scene** in the gallery. No sign-in needed, and nothing leaves your device unless you sign in and save or publish.

- **Brushes.** Nine on `1` to `9`: Crease, Move, Standard clay, Inflate, Pinch, Flatten, Rake, Drag and Polish. `Shift` smooths from any brush, and `Alt` turns a stroke over: Standard clay carves, and Crease, which cuts, raises. Each brush keeps its own size and settings.
- **Pencil pressure.** Apple Pencil pressure drives the strength of the stroke. Strength is set in centimetres for the brushes that push the surface.
- **Profile curves.** Clay, Crease, Polish and the Rake's tines each have a falloff curve you can edit, with presets.
- **Masking.** Paint a mask with `Ctrl`, mask one side of an edge loop with `Ctrl`+`Shift`+drag, and extract a masked region as a new object.
- **Poly groups.** Split an object into coloured groups by mask, by angle or by piece. Show, hide and mask by group.
- **Topology.** Subdivision levels, dynamic topology, voxel remesh and quad remesh.
- **Symmetry.** Mirror across X, Y or Z, set per brush.
- **Materials.** Set a material per object. Painting has its own workspace, **Paint**.
- **Objects.** Several objects in one scene, with a list to select, hide and lock them, a move, rotate and scale gizmo, and Duplicate, Mirror, Radial copies and Merge.
- **Create.** Primitives at real sizes and a library of base meshes: figures, heads, hands, feet and skulls.
- **Real sizes.** One unit is a centimetre, and the interface shows centimetres and millimetres.
- **Files.** Save and open `.bozz` scenes. Import and export OBJ, keeping the file's vertex order where it can.
- **Made for iPad.** Fingers orbit, pan and zoom. The Pencil sculpts. A resting palm is ignored.
- **Autosave.** Work in progress is kept on the device and shows in the gallery as an **In progress** card.

## Paint

<!-- Screenshot slot for the owner: docs/screenshots/paint.jpg, 1180x820, Paint with the Layers tab open. -->

Colour the model in layers. Open **Paint** from the path at the top, with **View**, **Paint**, or with `Shift`+`3`; the same scene as Sculpt, so go back and forth freely. Paint adds `?paint=1` to the address, so a reload opens it again.

- **Six tools.** Paint, Erase, Blur, Fill, Pick and Project on `1` to `6`, with Select on `Q`. Paint takes `Alt`+click to pick a colour and `Shift` to blur. The brush's size, strength, falloff, pressure and symmetry, the mask and hidden poly groups work as they do in Sculpt.
- **Paint layers.** A **Layers** tab with an eye, a name, a blend mode and an opacity a layer, newest on top, over a fixed **Base** (the colour the object had), which you can paint on too. Drag a layer by its handle to reorder; the menu has Rename, Duplicate, Merge down, Clear and Delete, and **Flatten all** is at the foot.
- **Blend modes.** Photoshop's 27, in its groups: Normal and Dissolve, the darken, lighten and contrast groups, Difference and its kin, and Hue, Saturation, Color and Luminosity.
- **Project.** Paints a reference picture that is in the view onto the model under the brush, through the brush's falloff, onto the points that face you.
- **Any level.** Paint on any subdivision level; the colour is kept on the highest one and every level shows it. Remesh and the like ask once to flatten both the sculpt and the paint layers.
- **Saved with the scene.** Layers, modes and opacities are saved in the `.bozz` file and the autosave; publishing and export use the colours as they show.

## Stage

<img width="1180" height="820" alt="Bozzetto Screenshot - Stage mode" src="docs/screenshots/stage.jpg" />

Light the piece, render it and publish it. Open **Stage** from the path at the top of Sculpt, or with `Shift`+`4`.

- **Render.** Lights with soft shadows, environment lighting, ten matcaps, tone mapping, ambient occlusion, depth of field, ground and background.
- **Turntable.** A slow turn around the piece. `Space` starts and stops it.
- **Output.** **Save image** saves a PNG. **Record reel** saves a turntable or a timelapse as MP4 or GIF, with a choice of aspect.
- **Publish.** Signed in, publish the piece as a model. It opens for others at the camera and look you set, and the card picture is your view.
- **Frames.** A timelapse is a sequence of `.obj` or `.glb` files, one per stage. Add them on the **Frames** tab, name the stages, and set the playback speed.

## Gallery and viewer

- **Gallery.** The site's templates as cards, led by a **Create** tile with **New scene**, **New armature**, **Import model** and **Create timelapse**. Your work in progress and the scenes kept on your device show here too.
- **Viewer.** A published model or timelapse plays as real geometry, not a video. Orbit it, relight it, change the material, and scrub a timelapse stage by stage.

## Accounts and Community

Sculpting and posing need no account. An account lets you keep work on the site and share it. Joining is by invite, and signing in uses a passkey or a code sent by email.

- **My projects.** Your saved scenes, models and timelapses, with your storage use. Open, rename, download or delete them.
- **Community.** Work that members share, newest first. Sort it, search by title or handle, and star what you like.
- **Sharing.** A model or timelapse in My projects has a **Share to Community** switch. Shared work is reviewed before it shows. It is to look at: there is nothing to download or copy.
- **Report.** **Moderation**, then **Report…** in the viewer sends a reviewer a report.
- **Account.** Change your handle and address, manage passkeys, see where you are signed in, download your data, or delete the account.

## Controls

Every key can be changed under **Edit → Preferences**. **Help → Hotkeys** (`H`) lists the keys as they are set. Double-click a slider to type a value.

### Everywhere

| Input | Action |
| --- | --- |
| Left drag, or one finger | Orbit |
| Middle drag, `Shift`+drag, or two fingers | Pan |
| Right drag, scroll, or pinch | Zoom |
| `F` / `A` | Frame the model / the whole scene |
| `P` | Perspective or orthographic |
| `Shift`, while orbiting | Snap to the nearest straight view |
| `Tab` | Hide and show the interface |
| `H` | Hotkeys |
| `Ctrl`+`Z` / `Ctrl`+`Shift`+`Z` | Undo / redo |

### Armature

| Input | Action |
| --- | --- |
| Tap a part | Select it and turn its joint |
| Drag a ring | Reach with that hand or foot |
| Double-click or hold a ring | Pin it, or let it go |
| Drag the arrowhead at a knee or elbow | Aim that knee or elbow |
| Drag the arrowhead in front of the face | Move the point the head looks at |
| Tap the box round the hips | Select the hips, to move and turn them |
| Drag the box round the hips | Move the whole figure |
| `X` | Symmetry on or off |
| `W` / `E` / `R` | Move the pelvis / rotate the selection / scale the selected part |
| `Shift`+`R` | Reset the pose |
| `Ctrl`+`Enter` | Send to Sculpt |

### Sculpt

| Input | Action |
| --- | --- |
| Drag on the model with the pen or mouse | Sculpt (`Alt` turns the stroke over, `Shift` smooths) |
| `1` to `9` | Brushes |
| `B` / `S`, held while dragging | Brush size / strength |
| `X` | Symmetry for the current brush |
| `Ctrl`+drag | Paint a mask (`Alt` unmasks) |
| `Ctrl`+`Shift`+drag across the model | Mask one side of an edge loop |
| `Ctrl`+`A` / `C` / `I` / `E` | Mask all / clear / invert / extract |
| `Ctrl`+`G` | Masked faces into a new poly group |
| `Shift`+`F` | Poly group colours on or off |
| `Ctrl`+`Shift`+click | Show one poly group alone |
| `Q` | Select tool |
| `T`, or `W` / `E` / `R` | Transform gizmo, or move / rotate / scale alone |
| `Alt`+`Q` | Solo the active object |
| `Ctrl`+`D` | Subdivide |
| `Ctrl`+`M` / `Ctrl`+`J` | Mirror / merge the selected objects |
| `Shift`+`W` | Wireframe |
| `Shift`+`1` / `2` / `3` / `4` | Armature / Sculpt / Paint / Stage, from any of them |

### Paint

| Input | Action |
| --- | --- |
| `1` to `6` | Paint, Erase, Blur, Fill, Pick, Project |
| `Alt`+click | Pick a colour (with Paint) |
| `Shift`+drag | Blur the paint (with Paint) |
| `Q` | Select tool |
| `Shift`+`1` / `2` / `4` | Armature / Sculpt / Stage |

The size and strength keys, symmetry, the mask, undo and redo, subdivision and the view keys are as in Sculpt.

### Stage and the viewer

| Input | Action |
| --- | --- |
| `Space` | Play or pause (in Stage, the turntable) |
| `←` / `→` | Step a frame |
| `1`, `2` to `9` | Lit, or a matcap |
| `Shift`+`S` | Shadows on or off |
| `G` | Cycle the ground |
| `L`, held while dragging | Move the key light (in Stage, the light picked with `1`, `2` or `3`) |
| `1`, `2`, `3` in Stage | Pick the key, fill or rim light for `L` |
| Drag a light's handle in Stage | Move the picked light; `Ctrl+Z` undoes it |

## Changelog

### v0.7.48

- **A smaller shadow ground.** With the ground set to Shadow only, it is now four times the model's largest side across, under the model: a metre for a 25 cm sphere. In Sculpt it was sized from the camera's distance instead, at least 14.6 m. A shadow keeps its full strength out to 35 percent of the ground's width from the middle and fades to nothing at its edge. Floor keeps its size.
- **No cavity edges on the ground.** The ground no longer counts in the depth the cavity reads, so the cavity draws no line at its edge and none where the camera's near plane cuts it at a low angle. GTAO still darkens where the model meets the ground: for it, the ground and the background below the horizon have one depth, so there is no step at the ground's edge, and the background above the horizon is never darkened. Depth of field sees the ground where it did.

### v0.7.47

- **The hip box stands level on the mannequins.** The box round the hips, its highlight and the turn gizmo follow the pelvis bone's frame, and the rig reader took that frame from the spine joint, which sits forward of the hip centre line: on the four mannequins it pitched the figure's frame, and the box with it, 10 to 24 degrees forward in the default pose. The root bone's tail is now a step along the bone's own axis, the direction the file itself carries, the convention the block presets and the Blender rig that builds the mannequins already use, so the figure's frame stands upright on every figure. Saved projects pick it up the same way when they load.

### v0.7.46

- **The default material matches the library's Plasteline.** A new scene's first material now carries Plasteline's subsurface (0.2), so it is the library's grey-green clay exactly. The two are identical now, so tapping the Plasteline tile marks this material in use rather than adding a second one. Scenes saved earlier keep their own values; one saved without subsurface still loads without it.

### v0.7.45

- **New armature on the armature page starts its scene over.** The File menu's New armature used to reset the armature alone and keep the scene and its materials. It now does the gallery's full reset: the scene, the armature and the look go, asking first when work is at risk, and the page opens clean with only its mannequin.
- **Help describes it as it is.** Armature mode's help said New armature "asks first if the pose and proportions would be lost"; it now says it starts over with a clean scene and asks first when work on this device would be replaced.

### v0.7.44

- **A new armature starts its scene over.** New armature used to clear only the armature record, so the sculpt scene and its materials carried into the new armature, and the mannequin, which takes the library's first material, wore the old one. It now clears the scene, the armature and the look, asking first when work is at risk, so a new armature opens with only its mannequin.
- **A new scene starts with Plasteline.** The default material is Plasteline, the grey-green clay, instead of Clay. It keeps Clay's plainness: no clear coat and no subsurface, so the four physical values stay off until a material asks for them.

### v0.7.43

- **A new scene starts its materials over.** A material you made in an earlier scene stayed in the library and carried into the next scene, and the mannequin in a new armature, which takes the library's first material, wore it. A new scene now gives the library back to its one Clay.

### v0.7.42

- **The light markers stay in Stage.** A marker for each light that is on shows for as long as you are in Stage: orange for the picked light, grey for the others. They used to fade a moment after a pick, which looked as if only the picked light was there. Tap or click a grey marker to pick its light.
- **Lighting is the picked light.** In Stage the Lighting tab has the Rig section, now with Rotate rig in it, and the picked light's own rows. The Scene tab lists all the lights.
- **Environment light is in the Scene tab** in Stage, under the lights and above Background and ground.
- **Display and Shadows are in Render** in Stage. The Display section (mode, matcap, colour, smooth shading, wireframe) is at the top of the Render tab, with the Shadows switch as its first row. The Material tab stays in Stage from Sculpt with its Surface section (you can tune the material while you light and frame); for a published project it shows only the lit ball.
- **Output is a tab again.** Save image and the turntable (or the reel) are in their own Output tab at the right, in both Stages. Render still opens first.
- **No Reference tab in Stage.** It is in Sculpt, Paint and Armature, where it is used.
- In the public viewer, Rotate rig is in the Rig section of the Lighting tab. Nothing else changes there.

### v0.7.41

- **The cavity starts softer.** A new scene starts with Strength 0.40, Radius 5 px and Softness 1.00. A scene or look saved before this keeps its own values.

### v0.7.40

- **The Material tab shows the material on a lit ball.** A small sphere at the top of the tab, in Sculpt, Paint, Armature and Stage. It follows the sliders as you drag, and shows clear coat and subsurface as the view does.
- **Scene materials in the asset library are lit balls.** The colour swatch stands in until the picture is drawn.
- **Saved light rigs have a picture.** **Save rig…** keeps a ball lit by those lights, and the library's Lighting tab shows it under **Scene**. A rig saved before this gets its picture the first time the tab shows it.
- The library's Materials tab no longer ends with the line about Lit.

### v0.7.39

- **A project's reference pictures come back when you reopen it.** On the device they were added on, a save could finish before an earlier one had landed, and the pictures or a picture's locked camera could be lost. Saves now land in order.
- **Flip and Greyscale show at once.** The button turned orange only after the picture had been redrawn, which could take a moment, so a tap looked missed. It now shows the moment you tap.
- **Turn a reference picture in the view.** While arranging, a round knob stands just outside the picture's top right corner: drag it to turn the picture about its centre. It lands on 0, 90, 180 and 270 degrees when you come within 4 degrees, and Shift gives steps of 15 degrees. A double tap on the knob sets the picture upright again. Two fingers now turn the picture as they scale it, and the row of tools has **Rotate 90°** after Flip, a quarter turn clockwise each tap. The row of tools stays level beside the turned picture. Resizing, Fit and the part of the view the picture covers all follow the turn, so the model around a turned picture is worked as always. Pictures kept before this stand upright.

### v0.7.38

- **New scene stays new after a reload.** A reload right after File > New scene could bring the scene before back. It no longer does.
- **A new scene starts without the last scene's armature.** A template's copy, another project, a device copy, an imported model, File > New scene, File > Open and Create > New scene all start with no armature. Opening the same project again keeps its own. Armatures saved to the library are never touched.
- **Delete the armature.** Tap the armature's row in the Scene panel, then its trash can, or press Delete with the row marked. It asks first, and Undo brings it back as it was. The scene saves without it, and a reload has none.
- **One project, one card, one name.** A scene saved to the library, the copy of it on this device and the project in the gallery are one card under the name it was saved with, and a rename in the library reaches the scene on this device. If you have edited it since the save, the card says the latest is on this device and opens that copy. The armature card says "the latest pose is on this device" only when it is true.
- **Fewer questions about work in progress.** Making or opening another scene asks only when something would be lost: edits since the last save to the library or to a file, or an armature no project holds as it stands. A scene saved with nothing changed since asks nothing.

### v0.7.37

- The gallery's New scene choice now reads "Sculpt and paint, starting from a shape or a base mesh."
- **The full Material panel in Stage.** Stage's Material tab has the same Surface section as Sculpt and Paint (the material, Albedo, Roughness, Metalness, Clear coat and Subsurface), so you can tune the material while you light and frame.
- **The HDRI background in orthographic.** It is drawn through the lens you had before switching, looking the same way, so it looks as it does in perspective instead of a few blurry pixels of the picture spread over the view.
- **Move a light by grabbing it in Stage.** The picked light shows handles in the view. A spot has three arrows at its lamp, each moving the lamp along one axis, and a ring at its aim point that drags the aim; the cone follows as you drag. Key, Fill and Rim show their marker with a ring, and dragging it turns the light round the model, the marker following the pen. Each drag is one undo step (**Ctrl+Z** now works in Stage), the Lighting tab follows, and a locked camera does not stop it. They are never in a saved image.
- **Double-tap to focus in Stage.** A double-tap (double-click with a mouse) on the model sets the depth of field's focus there, as in the viewer. It does nothing on a light's handle or lamp, and Sculpt still ignores it. A camera keeps its place and lens, not its focus, so the focus stays part of the look.
- **No line along the edge of the shadow ground.** With the ground set to Shadow only, a spot light's shadow no longer shows a thin dark line where the shadow region meets the edge of the ground. The shadow ground is also about three quarters wider than before, and every light's shadow on it thins out smoothly over its outer part, so a long shadow dies away instead of stopping at a hard line. Shadows near the model are as they were.
- **Softness for the cavity.** A new row under Radius, from 0 to 1, makes the cavity shading itself softer: smoother gradients across a crease and fewer speckles, while a crease still reads where it is. At 0 it looks as it did, so a saved look without it is unchanged. The shading is drawn to a small target of its own and blurred a little along each axis, never across the edge of a form, so no halo comes of it. Strength now starts at 1 (it was 0.9) and Softness at 0.3; a saved look keeps its own Strength and Radius.
- **Stage's panels.** At the left, Scene, Camera and Lighting; at the right, Material, Reference and Render (the Stage workspace for a project: Frames, Project, Material, Render). Output is gone: Render starts with Save image, the turntable and the reel, then Tone and Ambient occlusion.
- **A Scene tab in Stage.** It lists the lights (Key, Fill, Rim and any spot lights, each with an eye) and the cameras; a tap on a light picks it, the same pick as the keys 1 to 5. Objects show greyed. Create there makes a spot light or a camera, and Delete takes a picked spot light or camera out; undo brings it back.
- **Lighting shows one light.** The Lighting tab keeps the rig, shadows and environment at the top and shows the rows of the picked light under its name. Add spot light is gone from it (Create does it).
- **Background and ground move to the Scene tab** in Stage. Render keeps Tone and Ambient occlusion.

### v0.7.36

- **Clear coat and subsurface on a material.** The Material panel's Surface section has **Clear coat** and **Coat roughness** for a thin glossy layer, and **Subsurface** and **Subsurface colour** for a soft, warm look on skin and wax: the light wraps a little past the edge of the lit side. Each object keeps its own, saved with its material. At 0 nothing changes, and a scene from before looks as it did. The wax and plasteline presets have some subsurface, and wet clay, porcelain and plastic some clear coat.

### v0.7.35

- **The cavity finds creases, not outlines.** It darkens hollows such as wrinkles, pores, a carved groove or where two forms meet, at two sizes. It no longer draws a dark line behind the edge of a nose, a limb or a model in front of something farther away. Radius is in pixels of the working view and means the same at any zoom and in a Stage image of any size. Saved looks keep their Strength and Radius.

### v0.7.34

- **A proper blur for the environment background.** Bg blur is now a Gaussian over the background picture, from 0 (the sharp picture) up, with no blocks or steps and none of the model's colour in it at the silhouette. It never touches the model. A look keeps its Bg blur value and shows about the same softness.
- **Bokeh behind the model.** With depth of field on, the background takes the lens blur of something far away for the aperture, the same blur the model's far parts get, on top of Bg blur. With it off, only Bg blur applies.
- **A 2k picture for the background.** An environment can have a 2k file beside its 1k. The 1k always lights the scene; the 2k is fetched only once the HDRI is the background, replaces the 1k as the picture when it arrives, and is let go when the background goes off or the environment changes. An environment with no 2k shows the 1k as before.

### v0.7.33

- **Cameras in the Scene panel.** Create, Camera keeps the view you are looking through as a named camera, and a new group under the objects lists them with a Working view row first: a tap looks through one, a double tap renames it, Delete removes it, and undo brings it back. A camera you move keeps where you left it.
- **A padlock on a camera.** Through a locked camera orbit, pan, zoom, pinch, F, A, P, the Shift snap and Stage's turntable leave the view alone, and the first try says why. Sculpting and painting work as always, and Working view lets you look around again.
- **A camera has its own lens and projection.** Stage's Camera tab edits the camera you look through, and greys the two rows for a locked one.
- **Cameras tied to references.** A picture's card has a Camera choice: tied, the picture shows only through that camera, and Match view goes there. A picture with a saved view can make a locked camera of it with one tap.
- **Cameras are kept with the scene.** The autosave, Save file, Save to library and a published project carry them with their locks, ties and the one in use; a scene from before opens with none.

### v0.7.32

- **Spot lights.** The Lighting tab has **Add spot light**, for up to two spots beside the key, fill and rim. Each has a position, an aim, a cone angle and a penumbra from a hard edge to a soft one, and casts a shadow with the same softness as the other lights. They are kept in a rig and in the look.
- **Spot lights are drawn in Stage.** A small lamp and the outline of its cone show where each spot is and what it points at, hidden where the model is in front and never in a saved picture, a turntable or a thumbnail. **4** and **5** pick Spot 1 and Spot 2 for **L**, and a drag on the lamp moves the spot.

### v0.7.31

- **Hold Shift while orbiting to snap the view.** The view turns to the nearest straight view (Front, Back, Left, Right, Top or Bottom) and stays there, moving to the next as you turn past halfway. A small label names the view while you drag, and letting go of Shift turns freely again from where the view is. It works with the mouse, the Pencil and a finger, in every workspace.
- **Orthographic view, on `P`.** The Camera tab in Stage has a Projection choice, Perspective or Orthographic, and `P` switches it in Sculpt, Paint, Armature and Stage. What is in view keeps its size across the switch, the lens is greyed while it is orthographic, and the look saves it. The frame meter moved to `Shift`+`P`.

### v0.7.30

- **Import model reads more than OBJ.** In the gallery's Create window and in Sculpt's File menu, Import model opens .obj, .glb, .stl and .ply files (and a .gltf that holds everything in itself), every mesh in the file as one object with a group for each mesh. Colours, materials, textures, rigs and animations are left out. A file that cannot be read says why and leaves the scene as it was.
- **The Create choices are renamed.** The gallery offers New scene, New armature, Import model and, for the owner, Create timelapse. In Sculpt, File, New sculpt is now New scene, and Import OBJ is now Import model.

### v0.7.29

- A scene's armature now shows from the start. After a reload the mannequin is in Sculpt, Paint and Stage at once, with its pose, its eye and its material, without going to Armature first; New sculpt starts without one.

### v0.7.28

- **Preset materials in the asset library.** The Materials tab has Clays and casts (wax clay, wet clay, plasteline, plaster, plastic and more) and Metals (steel, silver, gold, copper, bronze and more) as rendered balls; a tap adds the material to the scene and gives it to the selected object.
- **The Material menu shows only what is in the scene.** It lists the scene's materials, New* and Browse…, which opens the asset library on the Materials tab.
- **A scene keeps its own matcaps.** The Material panel's matcap picker lists the matcaps the scene holds and ends with Browse…; the asset library adds a matcap to the scene when you tap it, and its Scene side lists them with a button to remove one.
- **The asset library opens in the middle and a little bigger.** About 560 by 520, centred between the top strip and the tool bar; a window you have moved or resized stays where you put it.

### v0.7.27

- **A proportion guide, a ruler in heads.** Turn it on in View > Proportion guide or the Model tab's Measure section: a vertical line stands beside the figure with its height in centimetres, a numbered tick for every head, and the total in heads. Type the head height or tap the crown and the chin to pick it (for the mannequin, From the head), choose a canon of 7½, 8, 8½ or your own count to see where its top should be, and show landmark ticks for the chin, nipples, navel, crotch and knees. It follows a pose or an edit, is kept with the scene, and is never in a saved picture.
- **Pinned calipers are rows in the Scene panel.** Each has a ruler mark, its name (double-tap to rename), its length, and an eye, under a Calipers heading below the objects. Tap a row, or the line in the view with the Calipers tool, to pick it: it is drawn in orange, and Delete or Backspace removes it. Pinning, deleting, renaming and hiding a caliper can be undone.
- **Calipers work on the armature.** With the mannequin standing in the scene, the Calipers tool measures on it too. Each end stays on the part it was placed on and moves with it when you pose the figure, and the length follows. If the mannequin is replaced or a figure is made from it, the ends stay where they were.

### v0.7.26

- **The Weight slider follows your finger at lower subdivision levels too.** It no longer waits for you to pause: the level on screen moves with every drag, a close approximation, and the exact result lands when you let go. The first drag on a layer at a dense level waits a moment while it works out the layer's effect.

### v0.7.25

- **The Scene panel's Material row shows a matcap in use.** In Matcap it reads "Matcap: VR04" and stays until you pick a material, which also returns the view to Lit.
- **Bozzetto is now Library in the asset library.** Its first button covers your own saved presets and the tools you subscribe to.
- **Scene on every tab of the asset library.** Where Mine was, the second button now reads Scene and lists what this scene holds: its materials as swatches, its objects (a tap selects one), the environment and the rigs in use, and the Tools kept in it.

### v0.7.24

- **Hold L moves the light from where it is.** With a finger or the Pencil, the light now turns only by what you drag after you touch down, so it no longer jumps to where the last touch ended. The same in Armature and in the viewer.
- **In Stage, 1, 2 and 3 pick which light L moves.** Key, Fill or Rim, in the order the Lighting tab lists them; Key is the pick when you enter Stage, and the status line names the light. While L is held, and for a moment after a pick, a marker for each light that is on shows around the model: orange for the one you will move, grey for the others. The markers are never in a saved image, turntable or thumbnail.
- **Stage has a hotkey guide of its own.** Press **H** in Stage and it says "Stage hotkeys" and lists only the keys that work there, whichever workspace you came from. Armature, Sculpt, Paint and Stage each show their own guide, and it changes with the workspace while it is open. Preferences has a Stage tab for its keys.

### v0.7.23

- **A layer's Weight slider shows its effect as you drag it.** The surface follows the slider while you hold it, for a layer and for a group. When a lower subdivision level is showing, it follows when you pause for a moment and again when you let go; on a very dense object it waits for the release after the first pause.

### v0.7.22

- **Create choices are plainer.** The primitives show their picture and name only, with no size under them, and the armatures are named Male, realistic, Female, blocks and so on. Base meshes come as one object until you choose parts, and the choice is remembered from now on.
- **A new Mask icon.** The Mask button on the left edge has a new icon, a roll of tape.

### v0.7.21

- The primitives in the Create choices and the Asset library's Models tab now have pictures, like the armatures and base meshes.

### v0.7.20

- **Asset library, more tabs.** The library has a **Models** tab with what Create offers (primitives, armatures and base meshes, with their pictures), and its **Materials**, **Lighting** and **HDRIs** tabs now hold the ten matcaps, the light rigs and the six environments as tiles. A tap uses one, as picking it in its panel does, and the panel and the window stay in step. An HDRI file is fetched only when you tap its tile.

### v0.7.19

- **A new scene starts empty, on Create.** A first visit, File, New sculpt and the gallery's new sculpt no longer begin with a sphere: the Scene panel opens on the choices you add things with, and a tap on one puts it in the scene, selected and in view. Old scenes open as they were.
- **Armatures in Create.** The Create menu and the empty Scene panel have an Armatures group with a picture tile for each mannequin and block figure. A tap loads Armature with that mannequin in its rest pose. If the scene's armature has been posed, it asks before replacing it.
- **Two small fixes.** In Armature, Tab hides the interface again when a Sculpt panel was left open. In a scene with no object, the Dynamic topology switch asks nothing and stays off.

### v0.7.18

- **Smooth and Mask buttons beside Carve.** On the left edge, a tap on Smooth or Mask applies it to the next stroke, and a long press keeps it on until you tap again, so an iPad without a keyboard can smooth and mask. Holding Shift or Ctrl still works, and Mask with Carve on unmasks. In Paint, Smooth is Blur and shows with the Paint tool.

### v0.7.17

- **The armature's row is named for the mannequin.** In the Scene tab it says, for instance, "Male mannequin, realistic" (or the model file's name), not the scene's name, and follows a change of preset.
- **An eye on the armature's row.** It hides and shows the mannequin in Sculpt, Paint and Stage; a hidden mannequin takes no press, casts no shadow and is left out of framing. In Armature it always shows. It stays as you left it after a reload.
- **The mannequin has a material.** The Material tab's Surface section shows its Albedo, Roughness and Metalness in Armature, in Sculpt and Paint with no object selected, and after a tap on the armature's row. Remesh to a figure gives the figure the same material.

### v0.7.16

- **A reference kept in Armature is not lost.** On Safari, a picture added in Armature before 0.7.14 could vanish after the first switch between Armature and Sculpt. Pictures brought over from the old Armature page are now copied before the old record is removed.

### v0.7.15

- **Reference blend modes are drawn by the app.** A reference set to Multiply, Screen, Overlay or any other mode is now blended with the model inside the 3D view. It used to be left to the browser, and did nothing in Safari on the iPad. Up to four pictures blend at once, the topmost ones.

### v0.7.14

- **The rings sit on the hands and feet.** Each ring is centred on its hand or foot, not off to one side.
- **Knee and elbow targets are points you place.** Drag one anywhere on the screen and the knee or elbow turns toward it. It no longer jumps to the joint when you press it. It stays where you put it on the body, goes with the hips and the chest, and follows a joint you turn by hand.
- **Armature in the page.** Armature is a workspace of the Sculpt page: no page change between Armature, Sculpt, Paint and Stage, and no question on a switch. It shows the same working view as Sculpt with the floor on, and shares Sculpt's Material and Reference panels and the one reference board. **Remesh to a figure** makes the figure from the posed mannequin without leaving the page; until you do, the mannequin shows in every workspace, listed in the Scene tab, and a stroke on it asks once whether to remesh it.

### v0.7.13

- **Scenes with sculpt layers save to the library.** The site's upload check still expected the first layers format and refused a scene with sculpt layers as damaged. It takes both formats now.
- **The head looks at a point.** The arrowhead in front of the face is now a point in the scene that you drag anywhere on the screen. The head keeps facing it however the figure moves, and it is drawn dimmer when the head cannot turn that far.
- **Knee and elbow targets follow the pointer.** On a straight leg or arm the target no longer sticks, and the knee or elbow keeps pointing where you left it.
- **The hips are one box.** The box round the hips is the box the hips show when selected. Tap it to select the hips and turn them with the rings, drag it to move the whole figure.
- **Pin a hand or foot with a double-click or a long press.** On a ring, a double-click or double-tap, or holding it still for a moment, pins it or lets it go.

### v0.7.12

- **Poly groups and dynamic topology.** While an object has dynamic topology on, its poly groups are kept but cannot be made or edited. A notice says so.

### v0.7.11

- **Asset library.** A window that floats over the view and stays open while you work. Open it with the **Library** button in the Tool panel or **View**, then **Asset library**. Its Tools tab shows every tool, Sculpt and Paint, and a tap takes one in hand. Press and hold a tool there and drag it onto the tool bar to put it at that place. Its Models, Materials, Lighting and HDRIs tabs hold what Create, the Material panel, the Lighting tab and its HDRI list offer.
- **Take a tool off the tool bar.** Drag it off the bar and let go, and it is off the bar and still in the library, with an **Undo**. The bar can be emptied, and **View**, then **Reset tool bar**, brings every tool back.
- **A tool in hand that is not on the bar** shows as one extra tile at the end of the tools, with a dashed line and no number. Drag it onto the bar to keep it.
- **Ten tools on a bar.** A tool bar holds ten tools, one for each number key. A full bar takes no more and says so.
- **A tool's menu.** Press and hold a tool on the bar, or in the library, and let go without moving, and a small menu opens with its settings and Add to or Remove from tool bar.

### v0.7.10

- **A reference behind the model is the right way up.** A picture set to Behind the model was drawn upside down, and moved down when its frame was moved up. It now sits under its frame.
- **References are not lost when another is removed.** On Safari, a picture kept from an earlier visit could lose its thumbnail when a later one was removed, and be gone after a reload. Pictures are now held apart from the device's storage once they are read back.
- **One row of tools on a reference.** Opacity is in the row of icons over the picture. The blend mode moved to the picture's card in the Reference panel.
- **Tapping a body part in Armature.** After a figure was posed or moved, taps on its hands, arms, feet, neck and head often selected nothing. They select the part again.
- **Ctrl+S saves.** Signed in, it is Save to library, in Sculpt, Paint, Stage and Armature. Signed out, it keeps the copy in this browser straight away instead of within the minute.
- **A shorter Armature panel.** The two long paragraphs on posing and the handles are gone from the panel. They are in Help.
- **More flexible joints.** The mannequins' joints turn further, most of all the hips, ankles, shoulders and spine, so a leap or a deep back bend can be posed. The forearm also twists further.

### v0.7.9

- **Arrange the tool bar.** Press and hold a tool, with the Pencil or a finger (with a mouse, press and drag), and drag it along the bar to a new place. The others make room and the number keys follow the order. Sculpt and Paint each keep their own order on the device, and **View**, then **Reset tool bar**, puts it back.

### v0.7.8

- **Tool settings kept with the scene.** Move's Falloff, Crease's Pinch, and Polish's Plane lock and Build-up used to go back to their defaults when a scene was opened again. They are now saved with it.
- **Your own tool keys show.** A key you set for a tool in Preferences now shows on its button and in its tip. The number keys belong to the places on the tool bar.
- **Layers headings.** The Layers panel's heading says Sculpt layers in Sculpt and Paint layers in Paint.

### v0.7.7

- **References: icons instead of menus.** Over a picture in the view the row of icons is Lock, Fit, Flip, Greyscale and Remove, and a row under the picture holds the blend mode and an Opacity slider. In the Reference panel each picture has its own row of icons: In view, Match view, Flip, Greyscale, Delete.
- **Reference controls stay in reach.** The rows over a picture keep clear of the top bar, the tabs and the tool bar, wherever the picture is.

### v0.7.6

- **Passkey sign-in.** Pressing Use a passkey just as the sign-in window opened could do nothing. It now signs in.
- **Reference buttons by touch.** The buttons over a reference picture in the view (Lock, Fit, Flip, Look, Remove) and the Look pop-up now answer a finger and the Pencil.
- **Smaller changes.** The paint tool has a paintbrush icon. The Layers icons read New layer, Add mask, New group, Delete. The work in progress comes back without the "Restored your last sculpt" notice; File, New sculpt starts a clean one.

### v0.7.5

- **Workspace keys.** `Shift`+`1` to `4` go to Armature, Sculpt, Paint and Stage from any of them, replacing `Shift`+`B` and `Shift`+`P`. `Esc` no longer leaves Stage. Each workspace remembers its own open panels, and Paint its tool, and changing workspace asks nothing.
- **Albedo tints the paint.** An object's material colour multiplies its paint: unpainted objects show their albedo, and a white albedo shows paint exactly as picked. A **Colour** choice in the Material tab shows Albedo and paint, Albedo only or Paint only. Scenes saved before look as they did.
- **Merge down keeps to the math.** The layer is composed onto the colours of the layer below, which keeps its own mode, opacity and mask.
- **Project paints only what the camera sees.** A part behind a nearer part, or behind another object in view, no longer takes projected colour.
- **Dynamic topology and layers.** Entering Paint with dynamic topology on shows a notice with a Turn off button, and both Layers tabs have the same button. Remesh, Merge, splitting and turning dynamic topology on now ask once before flattening paint layers, as they did for sculpt layers.
- **Smaller changes.** The top bar is a step darker, the gallery's logo sits cleanly on the page, and the Details overlay names the active paint layer.

### v0.7.0

- **A Paint workspace.** Painting has its own workspace between Sculpt and Stage (`Shift`+`B`), with Paint, Erase, Blur, Fill, Pick and Project on `1` to `6`. Project paints a reference picture in the view onto the model.
- **Layers.** Sculpt and Paint each have a **Layers** tab over a Base, one row per layer, with the active layer's controls at the top: a Weight for sculpt (type past 100% or below zero), a Photoshop blend mode and Opacity for paint. Layers go in groups and take a mask from the masking tool, and paint has fill layers. You can work on any subdivision level.
- **Stage gets Lighting, Camera and Render.** The look lives in Stage in three tabs, and Sculpt and Armature have no Render tab. The viewer shows Lighting. Hold `L`, or use **View > Move light**, to move the key light from anywhere.
- **Lighting rigs.** The Lighting tab has ten rigs (Key only, Three-point, Rembrandt and more). Save your own on the device and pass them on as `.bozzrig` files.
- **References.** A **Reference** tab holds pictures to look at while you work. Drag one into the view, place it, give it a blend mode and lock it so the Pencil goes through it. Pictures stay on your device and are never uploaded.
- **Calipers.** A new tool (`C`) measures between two points on the model in centimetres. Pin a measurement to keep it with the scene.
- **Armature controls.** The handles are grey outlines: rings at the hands and feet, a box round the hips and arrowheads for knees and elbows, orange only when selected. The head has a look-at handle that turns the head, neck and upper back together.
- **Every scene has a name.** A new scene is "Study 17 Nov"; tap the name to rename it. A quiet word beside it says Saved, Edited, Kept on this device or Not saved.
- **Details in the view.** Tris, levels, size and the active layer show as plain text at the top left of the view (**View > Details**, `Shift`+`I`).
- **One menu everywhere.** Every workspace has File, Edit, View and Help, every page has File, View and Help, and your @handle is at the right. **File > Open recent** lists your last ten projects. Material is a tab on the right.
- **Questions in the app's own window.** Delete, New sculpt and the like ask in a Bozzetto window that names the thing. Anything that loses work is a red button.
- **Your choice about saving.** On first visit Bozzetto asks whether to keep your work on this device. Signed out, File shows **Save file** and **Sign in to save to library**.
- **Sliders and touch.** Press anywhere on a slider's row and drag to change it. A two finger pan follows your fingers at any model size, and the view then turns around where you panned. Tab slides the interface away.
- **Smoother shadows.** A softer shadow edge uses more blur samples, so it stays smooth, and strong iPads (eight cores) start on a higher quality tier.
- **Stage and the viewer, tidied.** Stage's top bar says the size of the image Save image writes and the lens. Save image is in the Output panel only. The viewer's play bar keeps clear of an open panel, a greyed step in the path says why, and the loading screen shows only the logo.
- **Pages and viewer.** My projects, Community, Account and the viewer share the new look. The viewer has File and Moderation menus, and Close goes back to where you came from.
- **Smaller changes.** Create recommends New Sculpt, the hotkey guide fits and closes on Esc, the edge sliders name themselves while in use, card pictures fill their tiles, the top bar stays sharp on iPad, and the wireframe draws cleanly with ambient occlusion on.

### v0.6.4

- **New interface.** The app has a dark grey, square look. Sculpt and Armature share a title strip with File, Edit, View and Help, and the paper theme is gone.
- **Three workspaces.** Armature, Sculpt and Stage are workspaces with a path between them. Stage has Render and Output tabs and a Publish button.
- **Help menu.** Help topics cover every tool and option, and About and credits lists what the app uses.
- **Rake and Clay.** The Rake stops at depth, with a Stop at depth option. Clay is gentler and follows the surface. Strength is now a length in centimetres.
- **Brush curves.** Brush falloffs are curves you draw in the Tool panel. The tine rake is a new brush, Smooth gains a Surface mode, and brush alphas are removed.
- **Poly groups.** Faces can be grouped, coloured with `Shift`+`F`, hidden and split into objects. Blender base meshes open with groups.
- **New masking and remesh.** `Ctrl`+`Shift` and a drag masks one side of an edge loop. The Model panel gains Quad remesh with a progress bar and Cancel.
- **Smaller changes.** Zoom goes toward the work, the last object can be deleted, and ambient occlusion stays on while you turn the model. Shadows after poly group colours are fixed.

### v0.6.3

- **Centimetres.** Sizes are real lengths in centimetres. Older scenes open as before, with a Set scale banner asking how tall the object really is.
- **Channel box.** The Tool panel shows Translate, Rotate and Scale values for the active object, which you can type into.
- **Community.** The gallery has a Community page with sort, search, stars, author pages, Share to Community from My projects, and Report.
- **Review.** The owner and moderators review shared work on a Review page with Queue, Reports, History and Gallery tabs.
- **OBJ.** Create gains Import OBJ, and an imported OBJ keeps its vertex and face order when exported. Create timelapse saves to My projects when signed in.
- **Real sizes.** Primitives and mannequins come at real sizes, and the floor is fixed, with a Floor offset control.
- **Armature and viewer.** Proportions move the joints, `R` scales a part, and only the key light casts a shadow by default. Hold `L` to move the key light in the viewer.
- **Other changes.** Solo moves to the brush rail and each account gets 500 MB. A pen barrel button no longer leaves the view turning, and the gallery scrolls in Firefox. Timelapse recording is removed from the web app.

### v1.4.2

- **Stage mode.** A Stage button and `Shift`+`P` show the model alone, with a turntable and Save image.
- **Save turntable.** Stage can save the turntable as an MP4 or GIF, and `Space` starts and stops it.
- **Publishing from Stage.** The published project keeps the camera and the whole look.
- **Gallery pictures.** Thumbnails are 4:5 portraits.
- **Shadows.** Shadows are sharper because they are fitted to the subject, and the rim light now casts its shadow.
- **Armature.** The clavicles now mirror with symmetry on.
- **In progress card.** Work already saved to the library no longer shows a separate In progress card.
- **Legal pages.** The terms and privacy notice are complete.

### v1.4.1

- **Armature selection.** A part stays selected while you orbit, pan or zoom, and tapping a hand, foot or head ball selects it.
- **Armature floor.** Figures stand on the floor and the floor no longer moves. Plant feet now shows a ring under each held foot.
- **Armature undo.** Undo and redo work as in Sculpt, with `Ctrl+Z` and `Ctrl+Shift+Z`, and the Armature panel docks on the left.
- **Armature projects.** Save to library keeps a figure as a project in My projects, which opens back in Armature mode.
- **Backdrop.** Sculpt and Armature start on a neutral grey backdrop.
- **Create.** The Create menu has three buttons: New Sculpt, New Armature and Upload Model(s).

### v1.4

- **Templates.** The gallery shows the site's templates. A scene template opens in Sculpt as a copy, and Save to library keeps it as your own.
- **Accounts.** You can sign in with a passkey or an emailed code and join by invite. Accounts stay off until the site's owner switches them on.
- **My projects.** It lists your work and storage, and lets you open, download, rename and delete projects. Save to library goes there when signed in.
- **Account.** Change your handle, address and passkeys, and see where you are signed in. Download my data zips everything the site keeps about you, and Delete account removes it.
- **Owner tools.** Owner tools gained Invites, Users and Audit tabs.
- **Colour.** A painted model gets a Sculpt colours or Plain colour switch. Drag a background or light swatch onto the view to pick a colour, in a larger picker.
- **Voxel grid.** The remesh grid is drawn while you hold the Resolution slider, and Resolution goes up to 512. A remesh too big for the device is refused with a message.
- **Passkey check.** A test page under Preferences, Diagnostics checks whether passkeys work on your device.

### v1.3.5

- **Scene links ask first.** Opening a scene by its link asks before it replaces the work on the device.
- **Bad files.** A damaged or oversized `.bozz` file is refused with a reason instead of crashing the tab. An autosave that cannot be read is set aside and Sculpt starts fresh.
- **Sign out.** Sign out forgets the sign-in and removes the device's copies of your private lists.
- **Safer sign-in.** The server verifies sign-ins more strictly and refuses writes from other sites.

### v1.3.4

- **Faster frames.** Sculpt and Armature keep ambient occlusion still under a stroke. Preferences, Performance offers Fast frames or Full look.
- **Smoother view.** Navigation follows your hand more closely at any frame rate, and edges are smoothed once the view is still. Anti-aliasing can be set to When still, Always or Off.
- **Adaptive quality.** The app lowers quality when frames run slow and restores it when they recover. Panels no longer blur the view, and Panel opacity is set under Preferences, Appearance.
- **Diagnostics.** The Frame meter, Stall log and Input log are in Preferences, Diagnostics.
- **Updates.** A notice says when the app is downloading or has installed an update. The hotkey guide shows the version and a Check for updates button.
- **Projects.** Save to library uploads a private project when signed in and downloads a `.bozz` file when signed out. Projects can be public or private. An expired sign-in is reported clearly, and the scene is kept as Not uploaded.
- **Interface.** Capture is a floating window. The Model panel docks on the left under Scene with Mask and Extract inside it. Double-click or double-tap a slider to type a value.
- **Look and Armature.** Environment intensity has a more usable scale and the HDRI background has Bg brightness. GTAO no longer draws black outlines. `L` moves the key light in Armature, and a reach past a joint's limits settles on the nearest allowed pose.

### v1.3.3

- **Negative on a tap.** A tap on Negative carves the next stroke, and a long press latches carving on.
- **Arrow keys.** `↑` and `↓` walk the Scene list, and `Shift` extends the selection.
- **Brush sizes.** Every brush keeps its own size.
- **Autosave.** The autosave writes at most once a minute, which helps iPad freezes.
- **Timelapse capture.** Capture starts off for everyone until you tick Record timelapse.
- **Fix.** The World-scale box in the Tool panel now follows an opened scene.

### v1.3.2

- **Fingers navigate.** In every tool one finger orbits and two pan and zoom. The Pencil and mouse sculpt. Preferences has a Fingers sculpt too option.
- **iPad long press.** A long press on the canvas, toolbar or panels no longer triggers Safari actions or cancels the touch.
- **Zoom.** You can zoom much closer to the model, and zooming back out always works.
- **Move.** A Move stroke now starts on the model surface like other brushes.

### v1.3.1

- **Solo.** `Alt`+`Q` shows the active object alone in Sculpt.
- **Hip ball.** A violet ball in the hips of the Armature figure moves the whole figure.
- **Necks.** The mannequins' necks turn higher up.
- **Fix.** Undoing an add while another object is active no longer leaves the object drawn.

### v1.3

- **Armature for everyone.** The Create tile starts a new sculpt or armature for every visitor, and an armature in progress shows as a card.
- **Offline.** The base meshes, mannequins and default environment work offline from the first visit.
- **Default figure.** A new armature starts on the realistic male mannequin.
- **Mannequin fixes.** Mirrored right limbs no longer render inside out, the hips sit lower, the deltoid moves with the arm, and knees and elbows bend the right way.
- **Hips and joints.** The hips open outward and the head reaches through the spine.
- **Feet.** Both feet start pinned, and Plant feet keeps a foot on the ground flat. Pinned feet no longer snap round when the pelvis moves.
- **Armature defaults.** Symmetry starts off, and the balls win the click over nearby parts.
- **Gallery card.** The armature's gallery card has a picture of the figure.

### v1.2

- **Base meshes.** The Create menu offers Blender Studio's Human Base Meshes, including figures, heads, hands, feet, eyes, jaws and skulls.
- **Primitives.** Cone, capsule and an upright plane are new.
- **Mannequins.** Armature mode has male and female, realistic and stylized mannequins beside the blocks.
- **Wireframe.** The wireframe overlay draws quads as quads.
- **Clay.** Clay takes two photographed stencils, Thumbed and Cracked.
- **Offline.** The UI fonts work offline.

### v1.1

- **Sculpt mode (alpha).** Bozzetto can now sculpt, with ten brushes, pen pressure, 64-deep undo, masking, Extract and mirror symmetry.
- **Brushes.** Rake, Polish and Crease with Profile and Pinch sliders were added.
- **Topology.** Multiresolution, dynamic topology and voxel remesh are available.
- **Paint.** Vertex painting, named materials and an HSV colour picker are included.
- **Objects.** A transform gizmo on `W`, `E` and `R`, a multi-object outliner, a Select tool, and mirror and radial copies.
- **Hotkeys.** Every hotkey is editable under Edit, Preferences.
- **Files.** A File menu handles new, open, save, save to library, and OBJ import and export, with `.bozz` scene files.
- **Other.** Ten new matcaps, selectable tone mapping, timelapse capture, iPad support and autosave with an In progress gallery card.

### v1.01

- **Smaller frames.** Timelapse frames are about 3 to 4 times smaller.
- **Playback.** A loaded-frames bar and a buffering indicator were added.
- **Depth of field.** Double-click the model to set the focus.
- **Fixes.** Loading messages are clearer, and wireframe opacity and staging in unlit modes were fixed.

### v1.0

- **First public release.** It has a WebGPU renderer with a WebGL 2 fallback.
- **Timelapses.** Sculpt timelapses stream as real per-frame geometry.
- **Lighting.** A three-point rig, soft shadows and HDRI environment lighting.
- **Rendering.** Ambient occlusion and depth of field.
- **Staging.** A studio floor and pedestal.
- **Editor.** An in-browser editor exports a self-contained `.html`, plus MP4 and GIF reels.
- **Gallery.** The gallery shows portrait thumbnails.

## Source

The code is on [GitHub](https://github.com/vidarrapp/bozzetto) under the MIT
licence, and the app can be built and run from it; [`docs/`](docs/) has the
notes for that.

## Credits

- Sculpt mode is built on [SculptGL](https://github.com/stephomi/sculptgl)'s editing core, MIT, by Stephane GINIER. The vendored source and its license live in `src/sculpt/vendor/`.
- Quad remesh is [QuadriFlow](https://github.com/hjwdzh/QuadriFlow), BSD-3, by Jingwei Huang, Yichao Zhou, Matthias Niessner, Jonathan Shewchuk and Leonidas Guibas, compiled to WebAssembly by `tools/quadriflow-wasm/build.sh`, with LEMON, pcg32, Eigen and the Boost Graph Library compiled in; their licences are in `THIRD_PARTY_NOTICES.md`.
- Toolbar icons: [Uicons by Flaticon](https://www.flaticon.com/uicons).
- The base-mesh library is Blender Studio's [Human Base Meshes bundle](https://www.blender.org/download/demo-files/#asset-bundles) v1.4.1, CC0, by Dan Ulrich, Julien Kaspar, Paul Kotelevets and Tonatiuh de San Julián. Exported by `tools/export-basemeshes.py`; see `public/assets/basemeshes/LICENSE.txt`.
- The mannequins are the same bundle's primitive figures, by Paul Kotelevets and Julien Kaspar, rigged onto Bozzetto's bones by `tools/build-mannequins.py`; see `public/assets/armature/LICENSE.txt`.

## License

MIT. See [LICENSE](LICENSE).
