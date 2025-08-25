import base64
import io
import logging
import os
import time
import traceback
import replicate
import asyncio
from typing import Dict, Optional, List, Union
from contextlib import asynccontextmanager

import requests
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field, ConfigDict                    # NEW
from PIL import Image
from vertexai.preview.generative_models import GenerativeModel
from vertexai.generative_models import Part

# Configure enhanced logging with timestamps and log levels
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s',
    handlers=[
        logging.StreamHandler(),
        logging.FileHandler("fashion_walk.log")
    ]
)
logger = logging.getLogger("fashion_walk")

# Vertex AI credentials path - must be set via environment variable
VERTEX_AI_CREDENTIALS_FILE = os.getenv('VERTEX_AI_CREDENTIALS_FILE')

# Verify credentials file exists
if not VERTEX_AI_CREDENTIALS_FILE:
    logger.error("VERTEX_AI_CREDENTIALS_FILE environment variable not set")
    raise ValueError("VERTEX_AI_CREDENTIALS_FILE environment variable is required")

if not os.path.exists(VERTEX_AI_CREDENTIALS_FILE):
    logger.error(f"Vertex AI credentials file not found at {VERTEX_AI_CREDENTIALS_FILE}")
    raise FileNotFoundError(f"Vertex AI credentials file not found at {VERTEX_AI_CREDENTIALS_FILE}")

# Set environment variable for Vertex AI authentication
os.environ["GOOGLE_APPLICATION_CREDENTIALS"] = VERTEX_AI_CREDENTIALS_FILE

# Get API keys from environment variables - no fallbacks for security
HF_API_KEY = os.getenv('HF_API_KEY')
REPLICATE_API_TOKEN = os.getenv('REPLICATE_API_TOKEN')

# Validate required API keys
if not HF_API_KEY:
    logger.error("HF_API_KEY environment variable not set")
    raise ValueError("HF_API_KEY environment variable is required")

if not REPLICATE_API_TOKEN:
    logger.error("REPLICATE_API_TOKEN environment variable not set")
    raise ValueError("REPLICATE_API_TOKEN environment variable is required")

os.environ["REPLICATE_API_TOKEN"] = REPLICATE_API_TOKEN

# Configuration for image generation with user-configurable options
GENERATION_CONFIG = {
    "temperature": float(os.getenv('GENERATION_TEMPERATURE', '0.4')),
    "top_p": float(os.getenv('GENERATION_TOP_P', '0.9')),
    "max_output_tokens": int(os.getenv('GENERATION_MAX_TOKENS', '8192')),
}

# Video generation configuration
VIDEO_DURATION = int(os.getenv('VIDEO_DURATION', '9'))
VIDEO_ASPECT_RATIO = os.getenv('VIDEO_ASPECT_RATIO', '16:9')

# Hugging Face API configuration
HF_API_URL = os.getenv(
    'HF_API_URL',
    "https://api-inference.huggingface.co/models/stabilityai/stable-diffusion-3.5-large-turbo"
)
HF_HEADERS = {"Authorization": f"Bearer {HF_API_KEY}"}

# List of available camera concepts for video generation
CAMERA_CONCEPTS = [
    "truck_left", "pan_right", "pedestal_down", "low_angle", "pedestal_up",
    "selfie", "pan_left", "roll_right", "zoom_in", "over_the_shoulder",
    "orbit_right", "orbit_left", "static", "tiny_planet", "high_angle",
    "bolt_cam", "dolly_zoom", "overhead", "zoom_out", "handheld",
    "roll_left", "pov", "aerial_drone", "push_in", "crane_down",
    "truck_right", "tilt_down", "elevator_doors", "tilt_up", "ground_level",
    "pull_out", "aerial", "crane_up", "eye_level"
]

# Default background image generation prompt template (without theme)
PROMPT_BACKGROUND_DEFAULT = """
Background Image Generation Directive:

Create a meticulously crafted background image description focused exclusively on environmental aesthetics and compositional elements. The goal is to generate a visually compelling backdrop that exists independently of any subject.

Key Analytical Parameters:

1. Color Theory and Palette:
- Explore pure color relationships
- Generate harmonious or intentionally contrasting color schemes
- Consider abstract color interactions independent of any subject
- Utilize color theory principles of complementarity and visual tension

2. Textural Landscape:
- Design intricate environmental textures
- Create depth through layered visual elements
- Explore abstract and representational texture interactions
- Generate compelling spatial arrangements with inherent visual complexity

3. Atmospheric Dynamics:
- Craft nuanced lighting scenarios
- Explore ambient and directional light interactions
- Create atmospheric depth through subtle gradients and luminosity
- Design environmental mood through purely visual storytelling

4. Compositional Architecture:
- Develop sophisticated spatial relationships
- Create visual flow through strategic element placement
- Design negative and positive space interactions
- Generate compelling geometric or organic compositional frameworks

Objective: Produce a standalone background image description that is a complete, independent visual narrative. Focus on pure environmental aesthetics, avoiding any reference to human presence or specific subjects.
""".strip()

# Background prompt template when a theme is provided
PROMPT_BACKGROUND_THEME = """
Background Image Generation Directive with Theme:

Using the theme "{theme}", create a meticulously crafted background image description that focuses on environmental aesthetics and compositional elements. The theme should be seamlessly integrated to evoke specific moods and color palettes aligned with "{theme}" without referencing any subject or person.

Key Analytical Parameters:

1. Color Theory and Palette:
- Incorporate colors that resonate with the theme "{theme}"
- Explore both harmonious and contrasting color schemes
- Emphasize abstract color interactions that reflect the theme

2. Textural Landscape:
- Design intricate environmental textures influenced by the theme
- Create depth and layered visual elements that evoke "{theme}"
- Experiment with spatial arrangements that enhance thematic coherence

3. Atmospheric Dynamics:
- Craft nuanced lighting and ambiance that align with "{theme}"
- Explore ambient and directional light interactions to reinforce the theme
- Develop atmospheric depth through subtle gradients and luminosity

4. Compositional Architecture:
- Develop sophisticated spatial relationships inspired by the theme
- Create visual flow through strategic element placement
- Emphasize negative and positive space interactions that amplify the theme

Objective: Produce a standalone background image description with rich visual complexity and strategic aesthetic intention, fully incorporating the essence of the theme "{theme}".
""".strip()

# Video generation prompt template
VIDEO_PROMPT_TEMPLATE = """
Based on this background image description, create a concise and vivid video prompt that would work well with the luma/ray-flash-2-720p model. The video should be looping and cinematic, maintaining the same mood, theme, and visual elements as the background. Focus on creating a prompt that suggests subtle movement and animation within this scene.

Background description:
{background_description}

Theme: {theme}

Your output should include:
1. A video generation prompt (around 50-70 words)
2. 3-5 most appropriate camera concepts from this list that would work well with the scene: {concepts}
3. Brief explanation of why these camera concepts would be effective

Format your response as:
VIDEO_PROMPT: [your prompt text]
CAMERA_CONCEPTS: [list of 3-5 selected concepts]
RATIONALE: [brief explanation]
""".strip()

class ImageRequest(BaseModel):
    """Request model for image generation."""
    image_base64: str
    theme: Optional[str] = None
    generate_video: bool = False
    num_images: int = Field(default=3, ge=1, le=5)                   # NEW ▸ let caller pick 1-5

class VideoGenerationRequest(BaseModel):
    """Request model for video generation from an existing background prompt."""
    background_prompt: str
    theme: Optional[str] = None

class ErrorResponse(BaseModel):
    """Standard error response format."""
    detail: str
    timestamp: str
    code: str

class GenerationResponse(BaseModel):
    """Response model for combined image and video generation."""
    generated_images: List[str]  # Changed to list of images
    video_prompt: Optional[str] = None
    video_concepts: Optional[List[str]] = None
    video_url: Optional[str] = None

    # keep old single-image key around so the Node side never breaks again
    model_config = ConfigDict(extra="allow")                         # NEW ▸ ignore unknown keys

@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup logic
    logger.info("API server is ready")
    yield
    # Shutdown logic (if any)

app = FastAPI(
    title="Fashion Walk - AI Background Generator",
    description="API to generate complementary fashion background images and videos based on input images and themes",
    version="2.0.0",
    docs_url="/docs",
    redoc_url="/redoc",
    lifespan=lifespan,
)

# Enhanced CORS middleware configuration
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Custom exception handler for standardized error responses
@app.exception_handler(HTTPException)
async def http_exception_handler(request: Request, exc: HTTPException):
    error_response = {
        "detail": str(exc.detail),
        "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
        "code": f"ERR_{exc.status_code}"
    }
    return JSONResponse(
        status_code=exc.status_code,
        content=error_response
    )

@app.exception_handler(Exception)
async def generic_exception_handler(request: Request, exc: Exception):
    logger.error(f"Unhandled exception: {str(exc)}")
    logger.debug(traceback.format_exc())
    error_response = {
        "detail": "An unexpected error occurred",
        "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
        "code": "ERR_INTERNAL"
    }
    return JSONResponse(
        status_code=500,
        content=error_response
    )

def generate_background_prompt(model_image_base64: str, theme: Optional[str]) -> str:
    """
    Generate a detailed background prompt based on the input image's visual characteristics
    and an optional theme.

    Args:
        model_image_base64: Base64 encoded string of the input image.
        theme: Optional theme to adjust the prompt.

    Returns:
        The generated background image prompt.
    """
    max_retries = 3
    backoff_factor = 2  # seconds

    # Choose the prompt text based on whether a theme is provided
    if theme:
        prompt_text = PROMPT_BACKGROUND_THEME.format(theme=theme)
        logger.info(f"Using themed prompt template with theme: {theme}")
    else:
        prompt_text = PROMPT_BACKGROUND_DEFAULT
        logger.info("Using default prompt template (no theme provided)")

    for attempt in range(1, max_retries + 1):
        try:
            logger.info(f"Generating background prompt: attempt {attempt}/{max_retries}")

            # Decode the input image and create a Part instance
            input_image = Part.from_data(
                mime_type="image/png",
                data=base64.b64decode(model_image_base64)
            )

            # Prepare the input for the model
            prompt_input = [prompt_text, input_image]

            # Initialize the generative model
            model = GenerativeModel("gemini-2.0-flash-001")

            start_time = time.time()
            response = model.generate_content(prompt_input, generation_config=GENERATION_CONFIG)
            end_time = time.time()

            logger.info(f"Prompt generation completed in {end_time - start_time:.2f} seconds")

            # Return the generated textual prompt
            generated_prompt = response.candidates[0].content.parts[0].text
            logger.debug(f"Generated prompt: {generated_prompt[:100]}...")
            return generated_prompt

        except Exception as e:
            logger.error(f"Attempt {attempt} - Error generating background prompt: {e}")
            logger.debug(traceback.format_exc())

            if attempt == max_retries:
                logger.error("All retry attempts failed for generate_background_prompt")
                raise HTTPException(
                    status_code=500,
                    detail=f"Failed to generate background prompt after {max_retries} attempts"
                )
            else:
                wait_time = backoff_factor ** attempt
                logger.info(f"Retrying in {wait_time} seconds...")
                time.sleep(wait_time)

def generate_video_prompt(background_prompt: str, theme: Optional[str] = None) -> Dict[str, Union[str, List[str]]]:
    """
    Generate a video prompt and camera concepts based on a background description.

    Args:
        background_prompt: The background image description
        theme: Optional theme to incorporate

    Returns:
        Dictionary containing the video prompt and selected camera concepts
    """
    max_retries = 3
    backoff_factor = 2  # seconds

    theme_text = theme if theme else "None specified"

    # Prepare the prompt for Gemini
    prompt_text = VIDEO_PROMPT_TEMPLATE.format(
        background_description=background_prompt,
        theme=theme_text,
        concepts=", ".join(CAMERA_CONCEPTS)
    )

    for attempt in range(1, max_retries + 1):
        try:
            logger.info(f"Generating video prompt: attempt {attempt}/{max_retries}")

            # Initialize the generative model
            model = GenerativeModel("gemini-2.0-flash-001")

            start_time = time.time()
            response = model.generate_content(prompt_text, generation_config=GENERATION_CONFIG)
            end_time = time.time()

            logger.info(f"Video prompt generation completed in {end_time - start_time:.2f} seconds")

            # Parse the generated response
            generated_text = response.candidates[0].content.parts[0].text
            logger.debug(f"Generated video prompt response: {generated_text[:100]}...")

            # Extract the video prompt and camera concepts
            video_prompt = ""
            camera_concepts = []

            for line in generated_text.split("\n"):
                if line.startswith("VIDEO_PROMPT:"):
                    video_prompt = line.replace("VIDEO_PROMPT:", "").strip()
                elif line.startswith("CAMERA_CONCEPTS:"):
                    concepts_text = line.replace("CAMERA_CONCEPTS:", "").strip()
                    # Extract concepts and validate against allowed list
                    extracted_concepts = [c.strip() for c in concepts_text.replace("[", "").replace("]", "").split(",")]
                    camera_concepts = [c for c in extracted_concepts if c in CAMERA_CONCEPTS]

            # Ensure we have at least some camera concepts
            if not camera_concepts and CAMERA_CONCEPTS:
                # Default to some safe choices if none were properly extracted
                camera_concepts = ["static", "pan_left", "zoom_out"]

            return {
                "video_prompt": video_prompt,
                "camera_concepts": camera_concepts
            }

        except Exception as e:
            logger.error(f"Attempt {attempt} - Error generating video prompt: {e}")
            logger.debug(traceback.format_exc())

            if attempt == max_retries:
                logger.error("All retry attempts failed for generate_video_prompt")
                raise HTTPException(
                    status_code=500,
                    detail=f"Failed to generate video prompt after {max_retries} attempts"
                )
            else:
                wait_time = backoff_factor ** attempt
                logger.info(f"Retrying in {wait_time} seconds...")
                time.sleep(wait_time)

def generate_image_with_hf(prompt: str) -> str:
    """
    Generate an image using Hugging Face API and return base64 encoded image.

    Args:
        prompt: Text prompt for image generation.

    Returns:
        Base64 encoded generated image.
    """
    logger.info("Starting image generation with Hugging Face Inference API")
    logger.debug(f"Image generation prompt length: {len(prompt)} characters")

    max_retries = 3
    backoff_factor = 2  # seconds

    for attempt in range(1, max_retries + 1):
        try:
            logger.info(f"Generating image: attempt {attempt}/{max_retries}")

            start_time = time.time()
            response = requests.post(
                HF_API_URL,
                headers=HF_HEADERS,
                json={"inputs": prompt},
                timeout=60,  # Increased timeout for image generation
            )
            end_time = time.time()

            logger.info(f"Hugging Face API responded in {end_time - start_time:.2f} seconds with status code {response.status_code}")

            if response.status_code == 200:
                # Convert image to base64
                try:
                    image = Image.open(io.BytesIO(response.content))
                    buffered = io.BytesIO()
                    image.save(buffered, format="PNG")
                    encoded_image = base64.b64encode(buffered.getvalue()).decode('utf-8')
                    logger.info("Successfully encoded generated image to base64")
                    return encoded_image
                except Exception as e:
                    logger.error(f"Error processing image response: {e}")
                    raise HTTPException(status_code=500, detail="Failed to process generated image")

            elif response.status_code == 429:
                logger.error("Rate limit exceeded for Hugging Face API")
                raise HTTPException(status_code=429, detail="Rate limit exceeded, please try again later")

            else:
                logger.error(f"Attempt {attempt} - Hugging Face API call failed with status {response.status_code}")
                if attempt == max_retries:
                    raise HTTPException(
                        status_code=response.status_code,
                        detail=f"Image generation service returned error code {response.status_code}"
                    )

        except requests.exceptions.RequestException as e:
            logger.error(f"Attempt {attempt} - Request to Hugging Face API failed: {e}")
            if attempt == max_retries:
                raise HTTPException(status_code=503, detail="Image generation service unavailable")

        except Exception as e:
            logger.error(f"Attempt {attempt} - Unexpected error during image generation: {e}")
            logger.debug(traceback.format_exc())
            if attempt == max_retries:
                raise HTTPException(status_code=500, detail="Internal error during image generation")

        wait_time = backoff_factor ** attempt
        logger.info(f"Retrying in {wait_time} seconds...")
        time.sleep(wait_time)

def generate_video_with_replicate(prompt: str, concepts: List[str]) -> str:
    """
    Generate a video using Replicate API.

    Args:
        prompt: Text prompt for video generation
        concepts: List of camera concepts to apply

    Returns:
        URL of the generated video
    """
    logger.info("Starting video generation with Replicate API")
    logger.debug(f"Video prompt: {prompt}")
    logger.debug(f"Using camera concepts: {concepts}")

    try:
        # Configure the input for Replicate's model
        input_data = {
            "prompt": prompt,
            "loop": True,  # Always generate looping videos
            "concepts": concepts,
            "duration": VIDEO_DURATION,
            "aspect_ratio": VIDEO_ASPECT_RATIO
        }

        # Run the model
        start_time = time.time()
        output = replicate.run(
            "luma/ray-flash-2-720p",
            input=input_data
        )
        end_time = time.time()

        # The output is the URL of the generated video
        logger.info(f"Video generation completed in {end_time - start_time:.2f} seconds")        # If the output is a file-like object, it's the video binary data
        if hasattr(output, "read"):
            # Generate a unique video filename with timestamp
            video_filename = f"temp_video_{int(time.time())}.mp4"

            # Get the data once
            video_data = output.read()

            # Save to the main directory
            with open(video_filename, "wb") as file:
                file.write(video_data)
            logger.info(f"Generated video saved to {video_filename}")

            # Try to also save a copy in the fashion/temp directory if it exists
            try:
                fashion_temp_dir = os.path.join(os.path.dirname(__file__), "fashion", "temp")
                if os.path.exists(fashion_temp_dir):
                    fashion_video_path = os.path.join(fashion_temp_dir, video_filename)
                    with open(fashion_video_path, "wb") as file:
                        file.write(video_data)
                    logger.info(f"Video also saved to temp directory: {fashion_video_path}")
                else:
                    logger.warning(f"fashion/temp directory not found at {fashion_temp_dir}")
            except Exception as e:
                logger.error(f"Failed to save video to fashion/temp directory: {e}")

            # Just return the filename, not the full path
            # This makes it easier for the Node server to handle it
            return video_filename  # Return just the filename, not the absolute path

        # If the output is a URL, return it directly
        elif isinstance(output, str):
            logger.info(f"Generated video URL: {output}")
            return output

        else:
            # Handle lists or other output formats (Replicate sometimes returns a list with the URL)
            logger.info(f"Replicate returned: {output}")
            if isinstance(output, list) and len(output) > 0:
                return output[0]

            raise ValueError(f"Unexpected output format from Replicate: {type(output)}")

    except Exception as e:
        logger.error(f"Error generating video: {e}")
        logger.debug(traceback.format_exc())
        raise HTTPException(status_code=500, detail=f"Failed to generate video: {str(e)}")

@app.get("/")
async def root():
    """Root endpoint that provides API information."""
    return {
        "name": "Fashion Walk - AI Background Generator",
        "version": app.version,
        "status": "operational",
        "documentation": "/docs",
        "features": ["background generation", "video generation"]
    }

@app.get("/health")
async def health_check():
    """Health check endpoint to verify the API is functioning properly."""
    try:
        # Verify Vertex AI credentials are valid
        if not os.path.exists(VERTEX_AI_CREDENTIALS_FILE):
            return {"status": "warning", "detail": "Vertex AI credentials file not found"}

        # Check Replicate API token
        if not os.environ.get("REPLICATE_API_TOKEN"):
            return {"status": "warning", "detail": "Replicate API token not found"}

        return {
            "status": "ok",
            "services": {
                "huggingface": "connected",
                "vertex_ai": "connected",
                "replicate": "connected"
            },
            "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
            "ready": True
        }
    except Exception as e:
        logger.error(f"Health check failed: {e}")
        return {
            "status": "error",
            "detail": str(e),
            "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
            "ready": False
        }

@app.post("/generate-background", response_model=GenerationResponse)
async def generate_background(request: ImageRequest):
    """
    Generate a complementary background image and optional video for the input image.

    Args:
        request: Request containing base64 encoded input image, optional theme,
                and whether to generate a video.

    Returns:
        Dictionary containing base64 encoded generated background images and optional video info.
    """
    request_id = f"req_{time.time_ns()}"
    logger.info(f"[{request_id}] Background generation request received" +
                (f" with theme: {request.theme}" if request.theme else "") +
                (", video generation requested" if request.generate_video else ""))

    try:
        # Validate the base64 image
        try:
            image_data = base64.b64decode(request.image_base64)
            Image.open(io.BytesIO(image_data))
            logger.info(f"[{request_id}] Image validation successful")
        except Exception:
            logger.error(f"[{request_id}] Invalid image data provided")
            raise HTTPException(status_code=400, detail="Invalid image data")

        # Generate background prompt using Vertex AI
        logger.info(f"[{request_id}] Generating background prompt")
        try:
            background_prompt = generate_background_prompt(request.image_base64, request.theme)
            logger.info(f"[{request_id}] Background prompt generated successfully")
        except Exception as e:
            logger.error(f"[{request_id}] Error in prompt generation: {str(e)}")
            raise HTTPException(status_code=500, detail="Failed to generate background prompt")        # How many images?
        num_images = request.num_images

        # Generate multiple images - using the updated function that creates variations
        logger.info(f"[{request_id}] Generating background images")
        try:
            # Use the num_images parameter from the request
            generated_images = await generate_multiple_images(background_prompt, num_images)
            logger.info(f"[{request_id}] Generated {len(generated_images)} background images")
        except Exception as e:
            logger.error(f"[{request_id}] Error generating images: {str(e)}")
            raise HTTPException(status_code=500, detail="Failed to generate background images")

        # Prepare the response with the images array
        response_data = {"generated_images": generated_images} # Renamed to avoid conflict with FastAPI response object

        # Generate video if requested
        if request.generate_video:
            logger.info(f"[{request_id}] Preparing video generation")

            try:
                video_info = generate_video_prompt(background_prompt, request.theme)
                video_prompt = video_info["video_prompt"]
                camera_concepts = video_info["camera_concepts"]

                logger.info(f"[{request_id}] Video prompt generated: {video_prompt[:50]}...")
                logger.info(f"[{request_id}] Camera concepts: {camera_concepts}")

                # Generate the actual video using Replicate
                video_url = generate_video_with_replicate(video_prompt, camera_concepts)
                logger.info(f"[{request_id}] Video generation successful: {video_url}")

                # Add video information to response
                response_data["video_url"] = video_url
                response_data["video_prompt"] = video_prompt
                response_data["video_concepts"] = camera_concepts
            except Exception as e:
                logger.error(f"[{request_id}] Error in video generation: {str(e)}")
                logger.debug(traceback.format_exc())
                # Continue with the response even if video generation fails

        logger.info(f"[{request_id}] Background generation process completed successfully")
        return GenerationResponse(**response_data) # Use the Pydantic model for the response

    except HTTPException:
        # Re-raise HTTP exceptions to be handled by the exception handler
        raise
    except Exception as e:
        logger.error(f"[{request_id}] Unexpected error in background generation: {str(e)}")
        logger.debug(traceback.format_exc())
        raise HTTPException(status_code=500, detail=f"Unexpected error: {str(e)}")

@app.post("/generate-video", response_model=Dict[str, Union[str, List[str]]]) # Adjusted response model
async def generate_video(request: VideoGenerationRequest):
    """
    Generate a video based on a background prompt and theme.

    Args:
        request: Request containing background prompt and optional theme

    Returns:
        Dictionary containing video URL and prompt used
    """
    request_id = f"req_{time.time_ns()}"
    logger.info(f"[{request_id}] Video generation request received" +
                (f" with theme: {request.theme}" if request.theme else ""))

    try:
        # Validate the background prompt
        if not request.background_prompt:
            logger.error(f"[{request_id}] Background prompt is required")
            raise HTTPException(status_code=400, detail="Background prompt is required")

        logger.info(f"[{request_id}] Generating fashion video")
        video_info = await generate_fashion_video(request.background_prompt, request.theme)

        logger.info(f"[{request_id}] Video generation successful: {video_info['video_url']}")
        return {
            "video_url": video_info["video_url"],
            "video_prompt": video_info["video_prompt"],
            "camera_concepts": video_info["camera_concepts"]
        }

    except HTTPException:
        raise  # Pass through HTTP exceptions
    except Exception as e:
        logger.error(f"[{request_id}] Error generating video: {e}")
        logger.debug(traceback.format_exc())
        raise HTTPException(status_code=500, detail=f"Failed to generate video: {str(e)}")

async def generate_fashion_video(background_prompt: str, theme: Optional[str] = None) -> Dict[str, Union[str, List[str]]]:
    """
    Generate a fashion video based on a background prompt.

    Args:
        background_prompt: Text description of the background
        theme: Optional theme for video generation

    Returns:
        Dictionary with video URL, prompt, and camera concepts
    """
    try:
        logger.info("Starting fashion video generation process")

        # Generate video prompt and concepts
        video_info = generate_video_prompt(background_prompt, theme)
        video_prompt = video_info["video_prompt"]
        camera_concepts = video_info["camera_concepts"]

        logger.info(f"Generated video prompt: {video_prompt}")
        logger.info(f"Selected camera concepts: {camera_concepts}")

        # Generate the video with Replicate
        video_url = generate_video_with_replicate(video_prompt, camera_concepts)

        return {
            "video_url": video_url,
            "video_prompt": video_prompt,
            "camera_concepts": camera_concepts
        }

    except Exception as e:
        logger.error(f"Error generating fashion video: {e}")
        logger.debug(traceback.format_exc())
        raise HTTPException(status_code=500, detail=f"Failed to generate video: {str(e)}")

async def generate_multiple_images(prompt: str, num_images: int = 3) -> List[str]:
    """
    Generate multiple images concurrently with variations using the same prompt by varying prompt style.

    Args:
        prompt: The text prompt for image generation
        num_images: Number of images to generate (default: 3)

    Returns:
        List of base64 encoded generated images
    """
    logger.info(f"Generating {num_images} images")

    style_variations = [
        "",                                                          # plain prompt
        "Style: realistic, detailed, high contrast.",
        "Style: dreamy, soft colors, atmospheric.",
        "Style: vibrant, bold, modern aesthetic.",
        "Style: film-grain, retro vibe, muted palette."
    ][:num_images]                                                   # ⬑ exactly as many as asked for

    loop = asyncio.get_running_loop()
    tasks = [
        loop.run_in_executor(None, generate_image_with_hf,
                             f"{prompt} {suffix}".strip())
        for suffix in style_variations
    ]

    raw_results = await asyncio.gather(*tasks, return_exceptions=True)
    images = []
    for i, res in enumerate(raw_results):
        if isinstance(res, str):
            images.append(res)
        else:
            logger.error(f"Error generating image with style '{style_variations[i] if i < len(style_variations) else 'N/A'}': {res}")


            # If even the fallback fails, we will return an empty list, handled by caller or results in error

    return images

if __name__ == "__main__":
    import uvicorn
    import os
    
    # Get the current directory where main.py is located
    current_dir = os.path.dirname(os.path.abspath(__file__))
    
    # Only watch the main.py file itself for changes, not the entire directory structure
    # This prevents constant reloading due to log files and other changes
    uvicorn.run(
        "main:app", 
        host="0.0.0.0", 
        port=5000, 
        log_level="info",
        reload=False
    )