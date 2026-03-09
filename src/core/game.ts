import axios from "axios";
import { GAME_URL } from "../data/contants";

export class Game {
  enable_interceptor = false;

  constructor(enable_interceptor: boolean) {
    this.enable_interceptor = enable_interceptor;
  }

 getloadUrl = async () => {
  try {
    const response = await this.getUrl();
    return response;
  } catch (error) {
    console.error("Error loading game:", error);
  }
};

  getUrl = async () => {
    try {
      const response = await axios.get(GAME_URL, {
        timeout: 10000,
      });

      console.log(response.data);

      return {
        success: true,
        data: response.data,
      };
    } catch (error) {
      return {
        success: false,
        error: error.message || "Unknown error occurred",
      };
    }
  };
}
