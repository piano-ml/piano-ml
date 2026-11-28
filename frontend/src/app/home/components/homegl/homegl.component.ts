import { isPlatformBrowser } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { type AfterViewInit, ChangeDetectionStrategy, Component, type ElementRef, OnDestroy, ViewChild, inject, NgZone, PLATFORM_ID } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { shaderDescription } from '../../../shared/i18n/content-messages';

interface ShaderManifest {
  shaders: Array<{
    id: number;
    name: string;
    description: string;
  }>;
}

/**
 * The drawing buffer's size relative to the canvas's displayed size: the shader raymarches every pixel, and at
 * 3/4 size it does about half the work (at half size, the fine detail shimmered). CSS scales the picture up.
 */
export const RENDER_SCALE = 0.75;

interface ShaderSet {
  fragment: string;
  vertex: string;
  index: number;
  name?: string;
  description?: string;
}

@Component({
  selector: 'app-homegl',
  templateUrl: './homegl.component.html',
  styleUrl: './homegl.component.css',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HomeglComponent implements AfterViewInit, OnDestroy {

  @ViewChild('glCanvas') canvas!: ElementRef<HTMLCanvasElement>;

  private http = inject(HttpClient);
  private platformId = inject(PLATFORM_ID);
  private ngZone = inject(NgZone);
  private isBrowser: boolean;
  private animationFrameId: number | null = null;

  gl!: WebGLRenderingContext
  program!: WebGLProgram
  iTimeLocation!: WebGLUniformLocation
  iMouseLocation!: WebGLUniformLocation | null
  inPos!: GLint
  iResolution!: WebGLUniformLocation
  bufObjInx!: WebGLBuffer
  animationRunning: true | false = true;

  // Shaders chargés dynamiquement
  private availableShaders: ShaderSet[] = [];
  private selectedShader: ShaderSet | null = null;
  private isInitialized = false;

  constructor() {
    this.isBrowser = isPlatformBrowser(this.platformId);
    this.render = this.render.bind(this);
    this.resize = this.resize.bind(this);
  }

  /**
   * Charge dynamiquement tous les shaders disponibles
   * 1. Essaie d'abord de charger le manifeste
   * 2. Sinon, fait une recherche automatique
   */
  async loadAvailableShaders(): Promise<void> {

    // Méthode 1: Essayer de charger depuis le manifeste
    const manifestShaders = await this.loadFromManifest();

    if (manifestShaders.length > 0) {
      this.availableShaders = manifestShaders;
    } else {
      // Méthode 2: Recherche automatique
      await this.autoDiscoverShaders();
    }

    if (this.availableShaders.length > 0) {
      this.selectRandomShader();
    } else {
      console.error('❌ Aucun shader trouvé !');
    }
  }

  /**
   * Charge les shaders depuis le fichier manifeste
   */
  private async loadFromManifest(): Promise<ShaderSet[]> {
    try {
      const manifest = await firstValueFrom(this.http.get<ShaderManifest>('/assets/shader/manifest.json?'));
      if (!manifest?.shaders) {
        return [];
      }

      const loadPromises = manifest.shaders.map(shaderInfo =>
        this.tryLoadShaderSet(shaderInfo.id, shaderInfo.name, shaderInfo.description)
      );

      const results = await Promise.allSettled(loadPromises);
      return results
        .filter((result): result is PromiseFulfilledResult<ShaderSet> =>
          result.status === 'fulfilled' && result.value !== null)
        .map(result => result.value);
    } catch (error) {
      console.log('ℹ️ Pas de manifeste trouvé, utilisation de la détection automatique');
      return [];
    }
  }

  /**
   * Recherche automatique des shaders (fallback)
   */
  private async autoDiscoverShaders(): Promise<void> {
    const maxShaderFolders = 20; // Limite raisonnable
    const loadPromises: Promise<ShaderSet | null>[] = [];

    // Essaye de charger les shaders de 1 à maxShaderFolders
    for (let i = 1; i <= maxShaderFolders; i++) {
      loadPromises.push(this.tryLoadShaderSet(i));
    }

    const results = await Promise.allSettled(loadPromises);
    this.availableShaders = results
      .filter((result): result is PromiseFulfilledResult<ShaderSet> =>
        result.status === 'fulfilled' && result.value !== null)
      .map(result => result.value);

  }

  /**
   * Tente de charger un set de shaders depuis un dossier spécifique
   */
  private async tryLoadShaderSet(index: number, name?: string, description?: string): Promise<ShaderSet | null> {
    try {

      const [fragmentResponse, vertexResponse] = await Promise.all([
        firstValueFrom(this.http.get(`/assets/shader/${index}/fragment_shader.glsl`, { responseType: 'text' })),
        firstValueFrom(this.http.get(`/assets/shader/${index}/vertex_shader.glsl`, { responseType: 'text' }))
      ]);

      if (fragmentResponse && vertexResponse) {
        return {
          fragment: fragmentResponse,
          vertex: vertexResponse,
          index,
          name,
          description
        };
      }
      return null;
    } catch (error) {
      // Silencieux - c'est normal que certains dossiers n'existent pas
      return null;
    }
  }

  /**
   * Sélectionne aléatoirement un shader parmi ceux disponibles
   */
  selectRandomShader(): void {

    // Exclude shader 4 too heavy
    const filteredShaders = this.availableShaders.filter(s => s.index !== 4);
    if (filteredShaders.length > 0) {
      const randomIndex = Math.floor(Math.random() * filteredShaders.length);
      this.selectedShader = filteredShaders[randomIndex];
        console.log(`🔍 Loading shader ${this.selectedShader.index} ${this.selectedShader.name}...`);
    }
  }

  /**
   * Change de shader manuellement
   */
  switchToShader(index: number): void {
    const shader = this.availableShaders.find(s => s.index === index);
    if (shader) {
      this.selectedShader = shader;
      // Redémarrer l'initialisation WebGL si nécessaire
      if (this.gl && this.isInitialized) {
        this.tearDownGL();
        this.initGlAndProgram();
      }
    } else {
      console.warn(`⚠️ Shader ${index} non trouvé. Disponibles:`, this.availableShaders.map(s => s.index));
    }
  }

  /**
   * Retourne la liste des index de shaders disponibles
   */
  getAvailableShaderIndexes(): number[] {
    return this.availableShaders.map(s => s.index);
  }

  /**
   * Retourne des informations sur le shader actuellement sélectionné
   */
  getCurrentShaderInfo(): { index: number; name: string; description: string } | null {
    if (!this.selectedShader) {
      return null;
    }

    return {
      index: this.selectedShader.index,
      name: this.selectedShader.name || `Shader ${this.selectedShader.index}`,
      description: shaderDescription(this.selectedShader.index, this.selectedShader.description)
    };
  }

  /**
   * Retourne la liste complète des shaders disponibles avec leurs infos
   */
  getAllAvailableShaders(): Array<{ index: number; name: string; description: string }> {
    return this.availableShaders.map(shader => ({
      index: shader.index,
      name: shader.name || `Shader ${shader.index}`,
      description: shaderDescription(shader.index, shader.description)
    }));
  }

  /**
   * Force le rechargement des shaders
   */
  async reloadShaders(): Promise<void> {
    this.availableShaders = [];
    this.selectedShader = null;
    await this.loadAvailableShaders();
  }

  async initGlAndProgram() {
    if (!this.isBrowser) {
      return;
    }

    // S'assurer que les shaders sont chargés
    if (!this.selectedShader) {
      console.error('❌ Aucun shader sélectionné. Chargement des shaders...');
      await this.loadAvailableShaders();
    }

    if (!this.selectedShader) {
      console.error('❌ Impossible de charger les shaders');
      return;
    }

    try {
      const glContext = this.canvas.nativeElement.getContext('webgl', {
        // A full-screen quad: no multisampling nor depth buffer to fill, no blending with the page
        antialias: false,
        depth: false,
        alpha: false,
      });
      if (!glContext) {
        throw new Error('Unable to initialize WebGL. Your browser or machine may not support it.');
      }
      this.gl = glContext;
    } catch (e) {
      console.error('Error initializing WebGL', e);
    }
    if (!this.gl) {
      // The animated background is decorative: without WebGL the homepage simply goes without it
      // (a blocking alert() used to greet these visitors).
      console.warn('WebGL unavailable: the homepage background animation is disabled.');
      return;
    }

    // Set clear color to black, fully opaque
    this.gl.clearColor(0.0, 0.0, 0.0, 0.5);
    // Clear the color buffer with specified clear color
    this.gl.clear(this.gl.COLOR_BUFFER_BIT);

    const program = this.createProgram(
      [
        this.createShader(this.selectedShader.vertex, this.gl.VERTEX_SHADER, 0),
        this.createShader(this.selectedShader.fragment, this.gl.FRAGMENT_SHADER, 0)
      ].filter((shader): shader is WebGLShader => shader !== null));

    if (!program) {
      console.error('Error creating program');
      return;
    }
    this.program = program;

    if (!program) {
      console.error('Error creating program');
      return;
    }

    this.inPos = this.gl.getAttribLocation(this.program, "inPos");
    // biome-ignore lint/style/noNonNullAssertion: <explanation>
    this.iTimeLocation = this.gl.getUniformLocation(this.program, "iTime")!;
    this.iMouseLocation = this.gl.getUniformLocation(this.program, "iMouse"); // Peut être null si non utilisé
    // biome-ignore lint/style/noNonNullAssertion: <explanation>
    this.iResolution = this.gl.getUniformLocation(this.program, "iResolution")!;
    this.gl.useProgram(program);
    this.gl.uniform1f(this.gl.getUniformLocation(this.program, "iTime"), 0.);

    // Seulement initialiser iMouse si l'uniform existe
    if (this.iMouseLocation) {
      this.gl.uniform4f(this.iMouseLocation, 0.0, 0.0, 0.0, 0.0);
    }


    const pos = [-1, -1, 1, -1, 1, 1, -1, 1];
    const inx = [0, 1, 2, 0, 2, 3];
    const bufObjPos = this.gl.createBuffer();
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, bufObjPos);
    this.gl.bufferData(this.gl.ARRAY_BUFFER, new Float32Array(pos), this.gl.STATIC_DRAW);
    this.bufObjInx = this.gl.createBuffer();
    //this.bufObjInx.len = inx.length;
    this.gl.bindBuffer(this.gl.ELEMENT_ARRAY_BUFFER, this.bufObjInx);
    this.gl.bufferData(this.gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(inx), this.gl.STATIC_DRAW);


    this.gl.enableVertexAttribArray(this.inPos);
    this.gl.vertexAttribPointer(this.inPos, 2, this.gl.FLOAT, false, 0, 0);


    if (this.isBrowser) {
      window.onresize = this.resize;
    }
    this.resize();
    this.isInitialized = true;
    this.animationRunning = true;
    this.ngZone.runOutsideAngular(() => {
      this.animationFrameId = requestAnimationFrame(this.render);
    });
  }


  resize() {
    if (!this.isBrowser || !this.canvas) {
      return;
    }
    // The drawing buffer in the canvas's proportions, so the picture is not stretched
    const canvas = this.canvas.nativeElement;
    canvas.width = Math.round(canvas.clientWidth * RENDER_SCALE);
    canvas.height = Math.round(canvas.clientHeight * RENDER_SCALE);
  }



  render(deltaMS: number) {
    if (!this.gl) {
      return
    }
    this.gl.viewport(0, 0, this.canvas.nativeElement.width, this.canvas.nativeElement.height);
    // No clear: the quad covers every pixel
    this.gl.uniform1f(this.iTimeLocation, deltaMS / 1000.0);

    this.gl.uniform2f(this.iResolution, this.canvas.nativeElement.width, this.canvas.nativeElement.height);

    // Seulement mettre à jour iMouse si l'uniform existe
    if (this.iMouseLocation) {
      this.gl.uniform4f(this.iMouseLocation, 0.0, 0.0, 0.0, 0.0);
    }

    this.gl.drawElements(this.gl.TRIANGLES, 6, this.gl.UNSIGNED_SHORT, 0);
    if (this.animationRunning) {
      this.ngZone.runOutsideAngular(() => {
        this.animationFrameId = requestAnimationFrame(this.render);
      });
    }
  }


  tearDownGL() {
    this.animationRunning = false;
    if (this.animationFrameId !== null) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }

    if (this.gl) {
      this.gl.finish();
      this.gl.flush();
      this.gl.clear(this.gl.COLOR_BUFFER_BIT | this.gl.DEPTH_BUFFER_BIT);
      this.gl.deleteProgram(this.program);
      this.gl.deleteBuffer(this.bufObjInx);
      //this.gl.deleteBuffer(this.bu
      this.gl.deleteBuffer(this.gl.getParameter(this.gl.ARRAY_BUFFER_BINDING));
      this.gl.deleteBuffer(this.gl.getParameter(this.gl.ELEMENT_ARRAY_BUFFER_BINDING));
      this.gl.useProgram(null);
      this.gl = null as unknown as WebGLRenderingContext;
      this.program = null as unknown as WebGLProgram;
      this.bufObjInx = null as unknown as WebGLBuffer;
      if (this.canvas) {
        this.canvas.nativeElement.width = 0;
        this.canvas.nativeElement.height = 0;
      }
    }
  }

  async ngAfterViewInit(): Promise<void> {
    if (!this.isBrowser) {
      return;
    }

    // Chargement dynamique des shaders au démarrage
    await this.loadAvailableShaders();

    // Initialisation WebGL avec le shader sélectionné
    // Wrapped in runOutsideAngular to avoid keeping the app unstable during hydration
    this.ngZone.runOutsideAngular(async () => {
        await this.initGlAndProgram();
    });
  }

  ngOnDestroy(): void {
    this.tearDownGL();
    if (this.isBrowser && window.onresize === this.resize) {
      window.onresize = null;
    }
  }

  createProgram(shaders: WebGLShader[]): WebGLProgram | null {

    const program = this.gl.createProgram();
    for (let ii = 0; ii < shaders.length; ++ii) {
      this.gl.attachShader(program, shaders[ii]);
    }
    this.gl.linkProgram(program);
    // Check the link status
    const linked = this.gl.getProgramParameter(program, this.gl.LINK_STATUS);
    if (!linked) {
      // something went wrong with the link
      const lastError = this.gl.getProgramInfoLog(program);
      console.log(`Error in program linking:${lastError}`);
      this.gl.deleteProgram(program);
      return null;
    }
    // todo in create program !
    const status = this.gl.getProgramParameter(program, this.gl.LINK_STATUS);
    if (!status) {
      console.error(this.gl.getProgramInfoLog(program));
    }
    return program;
  }


  createShader(source: string, type: GLenum, offset: number): WebGLShader | null {

    const shader = this.gl.createShader(type);
    if (!shader) {
      console.error(`*** Error creating shader ${type}`);
      return null
    }
    this.gl.shaderSource(shader, source);
    this.gl.compileShader(shader);

    const compiled = this.gl.getShaderParameter(shader, this.gl.COMPILE_STATUS);

    if (!compiled) {
      // Something went wrong during compilation; get the error
      const lastError = this.gl.getShaderInfoLog(shader);
      console.error(`*** Error compiling shader ${source}:${lastError}`);
      this.gl.deleteShader(shader);
      return null;
    }

    return shader;
  }

}
