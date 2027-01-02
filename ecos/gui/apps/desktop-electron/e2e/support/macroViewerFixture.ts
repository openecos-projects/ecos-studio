import { randomUUID } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { promisify } from 'node:util'
import { cp, mkdir, mkdtemp, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'
import { vi } from 'vitest'
import { resolveOutDir } from './launch'
import {
  applyManualMacroIncompleteState,
  createSeededBackendWorkspace,
  resolveChipViewerBinary,
  resolveEccBinary,
  resolvePdkRoot,
} from './p0Fixtures'

const exec = promisify(execFile)

export async function macroViewerFixture(scenario: string, macroCount: 0 | 2 = 2) {
  const outDir = await mkdtemp(join(await resolveOutDir(scenario), 'run-'))
  const binaries = {
    ecc: resolveEccBinary(),
    viewer: resolveChipViewerBinary(),
    pdk: resolvePdkRoot(),
  }
  const seed = await createSeededBackendWorkspace({ outDir, workspaceId: 'ws_0001' })
  const { service, workspaceDir, projectRoot } = seed
  try {
    // post_floorplan rebuilds the core from this declaration on resume.
    await service.updateWorkspaceConfiguration({
      commandId: randomUUID(),
      workspaceHandle: seed.workspace.workspaceHandle,
      expectedWorkspaceRevision: seed.workspace.workspaceRevision ?? 1,
      configuration: {
        design: {},
        pdk: {},
        parameters: {
          'floorplan.die_builder.mode': 'die_size',
          'floorplan.die_builder.die_size.width_micron': (macroCount + 2) * 10,
          'floorplan.die_builder.die_size.height_micron': 50,
        },
      },
    })
    const geometry = await applyManualMacroIncompleteState(workspaceDir, {
      service,
      macroCount,
    })
    // Keep the regression's original SRAM instance names in both the DEF and
    // binary owner tables. Generate the latter through the real ECC exporter.
    if (macroCount) {
      // The post-floorplan routing halo needs a real routing layer on the master.
      const lef = await readFile(geometry.lefPath, 'utf8')
      await writeFile(
        geometry.lefPath,
        lef.replace(
          'END P0_RAM',
          '  OBS\n    LAYER MET1 ;\n    RECT 0 0 4 8 ;\n  END\nEND P0_RAM',
        ),
      )
      const def = gunzipSync(await readFile(geometry.defPath)).toString('utf8')
      // ICsprout55 SC9T_site sites are 200 x 1800 DBU. The native placer
      // derives the legal core from ROW records when it consumes the Tcl.
      const rows = Array.from(
        { length: 25 },
        (_, i) =>
          `ROW ROW_${i} SC9T_site 2000 ${2000 + i * 1800} ${i % 2 ? 'N' : 'FS'} DO 180 BY 1 STEP 200 0 ;`,
      ).join('\n')
      const floorplan = def
        .replace(/^COMPONENTS /m, rows + '\nCOMPONENTS ')
        .replace(/\bu_ram_(\d+)\b/g, 'u_sram_$1')
      await writeFile(geometry.defPath, gzipSync(floorplan))
      const session = await service.openWorkspace({ directory: workspaceDir })
      const regenerated = await service.defView({
        workspaceHandle: session.workspaceHandle,
        defPath: geometry.defPath,
      })
      await cp(
        dirname(regenerated.geometryManifestPath),
        dirname(geometry.manifestPath),
        { recursive: true },
      )
    }
    const session = await service.openWorkspace({ directory: workspaceDir })
    // ECC resolves step input readiness from the producing step's response.
    // Since ECC invalidates pre_floorplan when macro.placements is imported
    // without --commit-step-output, seed synthesis with a matching netlist so
    // `ecc run --resume` can rebuild pre_floorplan and advance through
    // macro_placement with the same hard-macro instances.
    const snapshot = JSON.parse(
      await readFile(join(workspaceDir, 'home/engineering-snapshot.json'), 'utf8'),
    ) as {
      stepOutputs?: {
        steps?: { step: string; verilog?: { path: string } }[]
      }
    }
    const synthOutput = snapshot.stepOutputs?.steps?.find(
      (item) => item.step === 'synthesis',
    )?.verilog?.path
    if (!synthOutput) throw new Error('Missing synthesis Verilog path in stepOutputs')
    const synthVerilogPath = join(workspaceDir, synthOutput)
    const macroDecls = Array.from(
      { length: macroCount },
      (_, i) => `  P0_RAM u_sram_${i} ();`,
    )
    const synthVerilog = [
      'module gcd (',
      '  input clk',
      ');',
      ...macroDecls,
      'endmodule',
      '',
    ].join('\n')
    await mkdir(dirname(synthVerilogPath), { recursive: true })
    await writeFile(
      synthVerilogPath,
      synthVerilogPath.endsWith('.gz') ? gzipSync(synthVerilog) : synthVerilog,
    )
    await writeFile(
      join(dirname(dirname(synthVerilogPath)), 'rsp.json'),
      JSON.stringify({
        schema_version: 1,
        step: 'synthesis',
        tool: 'yosys',
        attempt_id: 'step-attempt-' + randomUUID(),
        status: 'success',
        design: { def: null, verilog: synthVerilogPath, db: null },
        design_states: ['netlist'],
        outputs: {},
        design_source: null,
        upstream: {},
        warnings: [],
      }),
    )
    await writeFile(
      join(dirname(dirname(geometry.defPath)), 'rsp.json'),
      JSON.stringify({
        schema_version: 1,
        step: 'pre_floorplan',
        tool: 'ecc',
        attempt_id: 'step-attempt-' + randomUUID(),
        status: 'success',
        design: { def: geometry.defPath, verilog: null, db: null },
        design_states: ['floorplan'],
        outputs: {},
        design_source: null,
        upstream: {},
        warnings: [],
      }),
    )
    return {
      ...geometry,
      ...seed,
      ...session,
      binaries,
      outDir,
      projectRoot,
      workspaceDir,
      workspaceRevision: session.workspaceRevision ?? 1,
      designName: 'gcd',
      step: 'pre_floorplan',
      paramsPath: join(workspaceDir, 'home/params.toml'),
    }
  } catch (error) {
    await seed.cleanup()
    throw error
  }
}

export type MacroFixture = Awaited<ReturnType<typeof macroViewerFixture>>

export async function publishViewerCommand(
  directory: string,
  name: string,
  command: object,
) {
  const path = join(directory, name)
  await writeFile(path + '.tmp', JSON.stringify(command))
  await rename(path + '.tmp', path)
}

// AccessKit uses the Linux desktop accessibility bus. Isolate its settings
// and activated services from the developer's graphical session.
export async function startViewerAccessibility(outDir: string) {
  const runtime = join(outDir, 'accessibility')
  await mkdir(runtime, { recursive: true, mode: 0o700 })
  const env = {
    ...process.env,
    HOME: outDir,
    XDG_RUNTIME_DIR: runtime,
    DBUS_SESSION_BUS_ADDRESS: 'unix:abstract=ecos-viewer-' + randomUUID(),
  }
  const bus = spawn(
    'dbus-daemon',
    [
      '--session',
      '--nofork',
      '--print-address=1',
      '--address=' + env.DBUS_SESSION_BUS_ADDRESS,
    ],
    { env, stdio: ['ignore', 'pipe', 'inherit'] },
  )
  async function close() {
    if (bus.exitCode === null && bus.signalCode === null && bus.pid) {
      const exit = once(bus, 'exit')
      bus.kill()
      await exit
    }
  }
  try {
    const { done } = await bus.stdout[Symbol.asyncIterator]().next()
    if (done)
      throw new Error('Private accessibility bus exited before publishing its address')
    await exec(
      'gdbus',
      [
        'call',
        '--session',
        '--dest',
        'org.a11y.Bus',
        '--object-path',
        '/org/a11y/bus',
        '--method',
        'org.freedesktop.DBus.Properties.Set',
        'org.a11y.Status',
        'IsEnabled',
        '<true>',
      ],
      { env, timeout: 5000 },
    )
    return { address: env.DBUS_SESSION_BUS_ADDRESS, close }
  } catch (error) {
    await close()
    throw error
  }
}

// Drive the real egui control through AccessKit's Linux accessibility tree.
// Scope discovery to the authenticated viewer PID, including on shared displays.
export async function activateNativeResume(pid: number, env: NodeJS.ProcessEnv) {
  const script = `
import sys, gi
gi.require_version("Atspi", "2.0")
from gi.repository import Atspi
def activate(node):
    if node.get_name() in ("Resume Flow", "Save & Resume Flow", "Save & Resume"):
        if node.get_state_set().contains(Atspi.StateType.SENSITIVE) and node.get_n_actions() and node.do_action(0):
            return True
    return any(activate(node.get_child_at_index(i)) for i in range(node.get_child_count()))
desktop = Atspi.get_desktop(0)
for i in range(desktop.get_child_count()):
    app = desktop.get_child_at_index(i)
    if app.get_process_id() == int(sys.argv[1]) and activate(app):
        break
else:
    sys.exit("Native Resume Flow button unavailable")
`
  await vi.waitFor(
    () => exec('/usr/bin/python3', ['-c', script, String(pid)], { env, timeout: 4000 }),
    { timeout: 20000, interval: 300 },
  )
}

// Xvfb has no window manager. Deliver the standard WM_DELETE_WINDOW message
// to viewable top-level windows owned by this viewer that advertise it.
export async function closeNativeWindow(pid: number) {
  await exec('perl', [
    '-MX11::Protocol',
    '-e',
    `
    my $x = X11::Protocol->new;
    my $pid_atom = $x->atom("_NET_WM_PID");
    my $proto_atom = $x->atom("WM_PROTOCOLS");
    my $delete_atom = $x->atom("WM_DELETE_WINDOW");
    my (undef, undef, @children) = $x->QueryTree($x->root);
    my $sent = 0;
    for my $window (@children) {
      my ($value) = $x->GetProperty($window,$pid_atom,"AnyPropertyType",0,1,0);
      next unless length($value) == 4 && unpack("L",$value) == $ARGV[0];
      my %attr = $x->GetWindowAttributes($window);
      next unless ($attr{map_state} // "") eq "Viewable";
      my ($protocols) = $x->GetProperty($window,$proto_atom,"AnyPropertyType",0,16,0);
      next unless grep { $_ == $delete_atom } unpack("L*",$protocols);
      my $event = $x->pack_event(name=>"ClientMessage",window=>$window,type=>$proto_atom,
        format=>32,data=>pack("L5",$delete_atom,0,0,0,0));
      $x->SendEvent($window,0,0,$event);
      $sent++;
    }
    if ($sent > 0) {
      # Wait for Xvfb to process SendEvent before disconnecting. A flush
      # alone can leave the close request unread when this client exits.
      $x->GetInputFocus;
      exit 0;
    }
    die "No viewable WM_DELETE_WINDOW window for PID $ARGV[0]";
  `,
    String(pid),
  ])
}
